"""Persistence boundary for projects, corpora, sources and text chunks."""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Protocol, cast
from uuid import uuid4

from sqlalchemy import case, func, literal, select
from sqlalchemy import delete as sa_delete
from sqlalchemy.engine import CursorResult
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.sql.elements import ColumnElement

from ..persistence import orm
from .models import Corpus, LibrarySource, Project, ProjectSummary, SearchChunk, SourceChunk


class LibraryConflictError(ValueError):
    pass


class LibraryRepository(Protocol):
    async def create_project(self, owner_id: str, name: str, description: str = "") -> Project: ...

    async def list_projects(self, owner_id: str | None = None) -> list[ProjectSummary]: ...

    async def get_project(self, project_id: str) -> Project | None: ...

    async def create_corpus(self, project_id: str, name: str, description: str = "") -> Corpus: ...

    async def list_corpora(self, project_id: str) -> list[Corpus]: ...

    async def add_source(
        self,
        *,
        project_id: str,
        corpus_id: str,
        title: str,
        kind: str,
        status: str,
        origin_url: str,
        mime_type: str,
        content_hash: str,
        char_count: int,
        metadata: dict[str, object],
        chunks: list[dict[str, object]],
    ) -> LibrarySource: ...

    async def list_sources(
        self, project_id: str, corpus_id: str | None = None
    ) -> list[LibrarySource]: ...

    async def get_source(self, source_id: str) -> LibrarySource | None: ...

    async def list_chunks(self, source_id: str) -> list[SourceChunk]: ...

    async def set_source_status(self, source_id: str, status: str) -> LibrarySource | None: ...

    async def delete_source(self, source_id: str) -> bool: ...

    async def update_project(
        self, project_id: str, name: str, description: str | None
    ) -> Project: ...

    async def delete_project(self, project_id: str) -> bool: ...

    async def update_corpus(
        self, project_id: str, corpus_id: str, name: str, description: str | None
    ) -> Corpus: ...

    async def delete_corpus(self, project_id: str, corpus_id: str) -> bool: ...

    async def search_chunks(
        self, project_id: str, *, owner_id: str | None = None, limit: int = 5000,
        query: str | None = None,
    ) -> list[SearchChunk]: ...


def _project(row: orm.ResearchProjectRow, counts: tuple[int, int, int] = (0, 0, 0)) -> Project:
    return Project(
        id=row.id,
        name=row.name,
        description=row.description,
        owner_id=row.owner_id,
        corpus_count=counts[0],
        source_count=counts[1],
        included_source_count=counts[2],
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _corpus(row: orm.CorpusRow, source_count: int = 0) -> Corpus:
    return Corpus(
        id=row.id,
        project_id=row.project_id,
        name=row.name,
        description=row.description,
        source_count=source_count,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _source(row: orm.LibrarySourceRow, chunk_count: int = 0) -> LibrarySource:
    return LibrarySource(
        id=row.id,
        project_id=row.project_id,
        corpus_id=row.corpus_id,
        title=row.title,
        kind=row.kind,  # type: ignore[arg-type]
        status=row.status,  # type: ignore[arg-type]
        origin_url=row.origin_url,
        mime_type=row.mime_type,
        content_hash=row.content_hash,
        char_count=row.char_count,
        chunk_count=chunk_count,
        metadata=row.source_metadata or {},
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _chunk(row: orm.SourceChunkRow) -> SourceChunk:
    return SourceChunk(
        id=row.id,
        source_id=row.source_id,
        ordinal=row.ordinal,
        content=row.content,
        content_hash=row.content_hash,
        locator=row.locator,
        start_char=row.start_char,
        end_char=row.end_char,
        page_start=row.page_start,
        page_end=row.page_end,
        section=row.section,
    )


def _is_fk_error(exc: IntegrityError) -> bool:
    detail = str(getattr(exc, "orig", exc)).casefold()
    return "foreign key" in detail or "23503" in detail


class SqlLibraryRepository:
    def __init__(self, sessionmaker: async_sessionmaker[AsyncSession]) -> None:
        self._sm = sessionmaker

    async def create_project(self, owner_id: str, name: str, description: str = "") -> Project:
        project = orm.ResearchProjectRow(
            owner_id=owner_id, name=name.strip(), description=description.strip()
        )
        project.corpora = [orm.CorpusRow(name="主资料库", description="项目默认资料库")]
        try:
            async with self._sm() as session, session.begin():
                duplicate = await session.scalar(
                    select(orm.ResearchProjectRow.id).where(
                        orm.ResearchProjectRow.owner_id == owner_id,
                        func.lower(orm.ResearchProjectRow.name) == name.strip().lower(),
                    )
                )
                if duplicate is not None:
                    raise LibraryConflictError("同名研究项目已存在")
                session.add(project)
                await session.flush()
                await session.refresh(project)
        except IntegrityError as exc:
            raise LibraryConflictError("同名研究项目已存在") from exc
        return _project(project, (1, 0, 0))

    async def list_projects(self, owner_id: str | None = None) -> list[ProjectSummary]:
        async with self._sm() as session:
            corpus_counts = (
                select(orm.CorpusRow.project_id, func.count(orm.CorpusRow.id).label("count"))
                .group_by(orm.CorpusRow.project_id)
                .subquery()
            )
            source_counts = (
                select(
                    orm.LibrarySourceRow.project_id,
                    func.count(orm.LibrarySourceRow.id).label("count"),
                    func.sum(case((orm.LibrarySourceRow.status == "included", 1), else_=0)).label(
                        "included"
                    ),
                )
                .group_by(orm.LibrarySourceRow.project_id)
                .subquery()
            )
            stmt = (
                select(
                    orm.ResearchProjectRow,
                    func.coalesce(corpus_counts.c.count, 0),
                    func.coalesce(source_counts.c.count, 0),
                    func.coalesce(source_counts.c.included, 0),
                )
                .outerjoin(corpus_counts, corpus_counts.c.project_id == orm.ResearchProjectRow.id)
                .outerjoin(source_counts, source_counts.c.project_id == orm.ResearchProjectRow.id)
                .order_by(orm.ResearchProjectRow.updated_at.desc())
            )
            if owner_id is not None:
                stmt = stmt.where(orm.ResearchProjectRow.owner_id == owner_id)
            rows = (await session.execute(stmt)).all()
            return [
                _project(row, (int(corpora), int(sources), int(included)))
                for row, corpora, sources, included in rows
            ]

    async def get_project(self, project_id: str) -> Project | None:
        # Do not materialize every project (and all aggregate subqueries) for
        # a single ownership check.  This method is on the request path for
        # run creation and source access, so keep the lookup bounded by the
        # requested primary key.
        async with self._sm() as session:
            row = await session.get(orm.ResearchProjectRow, project_id)
            if row is None:
                return None
            corpus_count = await session.scalar(
                select(func.count(orm.CorpusRow.id)).where(orm.CorpusRow.project_id == project_id)
            )
            source_count = await session.scalar(
                select(func.count(orm.LibrarySourceRow.id)).where(
                    orm.LibrarySourceRow.project_id == project_id
                )
            )
            included_count = await session.scalar(
                select(func.count(orm.LibrarySourceRow.id)).where(
                    orm.LibrarySourceRow.project_id == project_id,
                    orm.LibrarySourceRow.status == "included",
                )
            )
            return _project(
                row,
                (int(corpus_count or 0), int(source_count or 0), int(included_count or 0)),
            )

    async def create_corpus(self, project_id: str, name: str, description: str = "") -> Corpus:
        row = orm.CorpusRow(
            project_id=project_id, name=name.strip(), description=description.strip()
        )
        try:
            async with self._sm() as session, session.begin():
                # 先确认项目存在再 add：add 之后的 get 会触发自动 flush，项目已被删除时
                # 直接抛外键 IntegrityError（500），走不到这里的 KeyError。
                project = await session.get(orm.ResearchProjectRow, project_id)
                if project is None:
                    raise KeyError(project_id)
                duplicate = await session.scalar(
                    select(orm.CorpusRow.id).where(
                        orm.CorpusRow.project_id == project_id,
                        func.lower(orm.CorpusRow.name) == name.strip().lower(),
                    )
                )
                if duplicate is not None:
                    raise LibraryConflictError("该项目中已存在同名资料库")
                session.add(row)
                project.updated_at = datetime.now(UTC)
                await session.flush()
                await session.refresh(row)
        except IntegrityError as exc:
            if _is_fk_error(exc):
                raise KeyError(project_id) from exc
            raise LibraryConflictError("该项目中已存在同名资料库") from exc
        return _corpus(row)

    async def list_corpora(self, project_id: str) -> list[Corpus]:
        async with self._sm() as session:
            rows = (
                await session.execute(
                    select(orm.CorpusRow, func.count(orm.LibrarySourceRow.id))
                    .outerjoin(orm.LibrarySourceRow)
                    .where(orm.CorpusRow.project_id == project_id)
                    .group_by(orm.CorpusRow.id)
                    .order_by(orm.CorpusRow.created_at, orm.CorpusRow.id)
                )
            ).all()
            return [_corpus(row, int(count)) for row, count in rows]

    async def add_source(
        self,
        *,
        project_id: str,
        corpus_id: str,
        title: str,
        kind: str,
        status: str,
        origin_url: str,
        mime_type: str,
        content_hash: str,
        char_count: int,
        metadata: dict[str, object],
        chunks: list[dict[str, object]],
    ) -> LibrarySource:
        row = orm.LibrarySourceRow(
            project_id=project_id,
            corpus_id=corpus_id,
            title=title,
            kind=kind,
            status=status,
            origin_url=origin_url,
            mime_type=mime_type,
            content_hash=content_hash,
            char_count=char_count,
            source_metadata=metadata,
        )
        row.chunks = [orm.SourceChunkRow(**chunk) for chunk in chunks]
        try:
            async with self._sm() as session, session.begin():
                corpus = await session.get(orm.CorpusRow, corpus_id)
                if corpus is None or corpus.project_id != project_id:
                    raise KeyError(corpus_id)
                project = await session.get(orm.ResearchProjectRow, project_id)
                if project is None:
                    raise KeyError(corpus_id)
                duplicate = await session.scalar(
                    select(orm.LibrarySourceRow.id).where(
                        orm.LibrarySourceRow.corpus_id == corpus_id,
                        orm.LibrarySourceRow.content_hash == content_hash,
                    )
                )
                if duplicate is not None:
                    raise LibraryConflictError("相同内容已经导入该资料库")
                session.add(row)
                project.updated_at = datetime.now(UTC)
                await session.flush()
                await session.refresh(row)
        except IntegrityError as exc:
            if _is_fk_error(exc):
                raise KeyError(corpus_id) from exc
            raise LibraryConflictError("相同内容已经导入该资料库") from exc
        return _source(row, len(chunks))

    async def list_sources(
        self, project_id: str, corpus_id: str | None = None
    ) -> list[LibrarySource]:
        async with self._sm() as session:
            stmt = (
                select(orm.LibrarySourceRow, func.count(orm.SourceChunkRow.id))
                .outerjoin(orm.SourceChunkRow)
                .where(orm.LibrarySourceRow.project_id == project_id)
                .group_by(orm.LibrarySourceRow.id)
                .order_by(orm.LibrarySourceRow.created_at.desc())
            )
            if corpus_id is not None:
                stmt = stmt.where(orm.LibrarySourceRow.corpus_id == corpus_id)
            rows = (await session.execute(stmt)).all()
            return [_source(row, int(count)) for row, count in rows]

    async def get_source(self, source_id: str) -> LibrarySource | None:
        async with self._sm() as session:
            result = (
                await session.execute(
                    select(orm.LibrarySourceRow, func.count(orm.SourceChunkRow.id))
                    .outerjoin(orm.SourceChunkRow)
                    .where(orm.LibrarySourceRow.id == source_id)
                    .group_by(orm.LibrarySourceRow.id)
                )
            ).first()
            return _source(result[0], int(result[1])) if result is not None else None

    async def list_chunks(self, source_id: str) -> list[SourceChunk]:
        async with self._sm() as session:
            rows = (
                await session.scalars(
                    select(orm.SourceChunkRow)
                    .where(orm.SourceChunkRow.source_id == source_id)
                    .order_by(orm.SourceChunkRow.ordinal)
                )
            ).all()
            return [_chunk(row) for row in rows]

    async def set_source_status(self, source_id: str, status: str) -> LibrarySource | None:
        async with self._sm() as session, session.begin():
            row = await session.get(orm.LibrarySourceRow, source_id)
            if row is None:
                return None
            row.status = status
            row.updated_at = datetime.now(UTC)
            project = await session.get(orm.ResearchProjectRow, row.project_id)
            if project is not None:
                project.updated_at = datetime.now(UTC)
        return await self.get_source(source_id)

    async def delete_source(self, source_id: str) -> bool:
        async with self._sm() as session, session.begin():
            row = await session.get(orm.LibrarySourceRow, source_id)
            if row is None:
                return False
            project_id = row.project_id
            await session.execute(
                sa_delete(orm.LibrarySourceRow).where(orm.LibrarySourceRow.id == source_id)
            )
            project = await session.get(orm.ResearchProjectRow, project_id)
            if project is not None:
                project.updated_at = datetime.now(UTC)
            return True

    async def update_project(
        self, project_id: str, name: str, description: str | None
    ) -> Project:
        cleaned = name.strip()
        try:
            async with self._sm() as session, session.begin():
                project = await session.get(orm.ResearchProjectRow, project_id)
                if project is None:
                    raise KeyError(project_id)
                duplicate = await session.scalar(
                    select(orm.ResearchProjectRow.id).where(
                        orm.ResearchProjectRow.owner_id == project.owner_id,
                        func.lower(orm.ResearchProjectRow.name) == cleaned.lower(),
                        orm.ResearchProjectRow.id != project_id,
                    )
                )
                if duplicate is not None:
                    raise LibraryConflictError("同名研究项目已存在")
                project.name = cleaned
                if description is not None:
                    project.description = description.strip()
                project.updated_at = datetime.now(UTC)
        except IntegrityError as exc:
            raise LibraryConflictError("同名研究项目已存在") from exc
        updated = await self.get_project(project_id)
        if updated is None:
            raise KeyError(project_id)
        return updated

    async def delete_project(self, project_id: str) -> bool:
        # DB 级 ondelete=CASCADE 清理资料库/来源/片段，研究任务的 project_id 置空；
        # 不走 ORM 级联，避免把整个项目的片段逐行载入内存。
        async with self._sm() as session, session.begin():
            result = await session.execute(
                sa_delete(orm.ResearchProjectRow).where(orm.ResearchProjectRow.id == project_id)
            )
            return bool(cast("CursorResult[Any]", result).rowcount)

    async def update_corpus(
        self, project_id: str, corpus_id: str, name: str, description: str | None
    ) -> Corpus:
        cleaned = name.strip()
        try:
            async with self._sm() as session, session.begin():
                corpus = await session.get(orm.CorpusRow, corpus_id)
                if corpus is None or corpus.project_id != project_id:
                    raise KeyError(corpus_id)
                duplicate = await session.scalar(
                    select(orm.CorpusRow.id).where(
                        orm.CorpusRow.project_id == project_id,
                        func.lower(orm.CorpusRow.name) == cleaned.lower(),
                        orm.CorpusRow.id != corpus_id,
                    )
                )
                if duplicate is not None:
                    raise LibraryConflictError("该项目中已存在同名资料库")
                corpus.name = cleaned
                if description is not None:
                    corpus.description = description.strip()
                now = datetime.now(UTC)
                corpus.updated_at = now
                project = await session.get(orm.ResearchProjectRow, project_id)
                if project is not None:
                    project.updated_at = now
                await session.flush()
                source_count = await session.scalar(
                    select(func.count(orm.LibrarySourceRow.id)).where(
                        orm.LibrarySourceRow.corpus_id == corpus_id
                    )
                )
                await session.refresh(corpus)
                return _corpus(corpus, int(source_count or 0))
        except IntegrityError as exc:
            if _is_fk_error(exc):
                raise KeyError(corpus_id) from exc
            raise LibraryConflictError("该项目中已存在同名资料库") from exc

    async def delete_corpus(self, project_id: str, corpus_id: str) -> bool:
        async with self._sm() as session, session.begin():
            result = await session.execute(
                sa_delete(orm.CorpusRow).where(
                    orm.CorpusRow.id == corpus_id, orm.CorpusRow.project_id == project_id
                )
            )
            if not cast("CursorResult[Any]", result).rowcount:
                return False
            project = await session.get(orm.ResearchProjectRow, project_id)
            if project is not None:
                project.updated_at = datetime.now(UTC)
            return True

    async def search_chunks(
        self, project_id: str, *, owner_id: str | None = None, limit: int = 5000,
        query: str | None = None,
    ) -> list[SearchChunk]:
        async with self._sm() as session:
            stmt = (
                select(orm.SourceChunkRow, orm.LibrarySourceRow)
                .join(orm.LibrarySourceRow)
                .join(
                    orm.ResearchProjectRow,
                    orm.ResearchProjectRow.id == orm.LibrarySourceRow.project_id,
                )
                .where(
                    orm.LibrarySourceRow.project_id == project_id,
                    orm.LibrarySourceRow.status == "included",
                )
                .order_by(orm.LibrarySourceRow.created_at.desc(), orm.SourceChunkRow.ordinal)
                .limit(limit)
            )
            if owner_id is not None:
                stmt = stmt.where(orm.ResearchProjectRow.owner_id == owner_id)
            if query is not None:
                from .search import _terms

                terms = _terms(query)
                if not terms:
                    return []
                # Apply relevance to the entire authorized corpus BEFORE the
                # limit. This portable candidate stage avoids excluding old
                # papers solely because 5,000 newer chunks exist. The existing
                # BM25/diversity stage still performs the final ranking.
                score: ColumnElement[int] = literal(0)
                for term in terms:
                    score = score + case(
                        (func.lower(orm.LibrarySourceRow.title).contains(term, autoescape=True), 3),
                        else_=0,
                    ) + case(
                        (func.lower(orm.SourceChunkRow.section).contains(term, autoescape=True), 2),
                        else_=0,
                    ) + case(
                        (func.lower(orm.SourceChunkRow.content).contains(term, autoescape=True), 1),
                        else_=0,
                    )
                stmt = stmt.where(score > 0).order_by(None).order_by(
                    score.desc(), orm.LibrarySourceRow.id, orm.SourceChunkRow.ordinal,
                )
            rows = (await session.execute(stmt)).all()
            return [
                SearchChunk(
                    **_chunk(chunk).model_dump(),
                    project_id=source.project_id,
                    source_title=source.title,
                    source_kind=source.kind,
                    origin_url=source.origin_url,
                )
                for chunk, source in rows
            ]


class InMemoryLibraryRepository:
    """Feature-complete in-memory implementation used by HTTP and executor tests."""

    def __init__(self) -> None:
        self.projects: dict[str, Project] = {}
        self.corpora: dict[str, Corpus] = {}
        self.sources: dict[str, LibrarySource] = {}
        self.chunks: dict[str, list[SourceChunk]] = {}

    async def create_project(self, owner_id: str, name: str, description: str = "") -> Project:
        if any(
            p.owner_id == owner_id and p.name.casefold() == name.strip().casefold()
            for p in self.projects.values()
        ):
            raise LibraryConflictError("同名研究项目已存在")
        now = datetime.now(UTC)
        project = Project(
            id=str(uuid4()),
            name=name.strip(),
            description=description.strip(),
            owner_id=owner_id,
            corpus_count=1,
            created_at=now,
            updated_at=now,
        )
        corpus = Corpus(
            id=str(uuid4()),
            project_id=project.id,
            name="主资料库",
            description="项目默认资料库",
            created_at=now,
            updated_at=now,
        )
        self.projects[project.id] = project
        self.corpora[corpus.id] = corpus
        return project.model_copy(deep=True)

    async def list_projects(self, owner_id: str | None = None) -> list[ProjectSummary]:
        result: list[ProjectSummary] = []
        for project in self.projects.values():
            if owner_id is not None and project.owner_id != owner_id:
                continue
            corpora = [c for c in self.corpora.values() if c.project_id == project.id]
            sources = [s for s in self.sources.values() if s.project_id == project.id]
            result.append(
                project.model_copy(
                    update={
                        "corpus_count": len(corpora),
                        "source_count": len(sources),
                        "included_source_count": sum(s.status == "included" for s in sources),
                    }
                )
            )
        return sorted(
            result,
            key=lambda item: item.updated_at or datetime.min.replace(tzinfo=UTC),
            reverse=True,
        )

    async def get_project(self, project_id: str) -> Project | None:
        project = self.projects.get(project_id)
        if project is None:
            return None
        corpora = [item for item in self.corpora.values() if item.project_id == project_id]
        sources = [item for item in self.sources.values() if item.project_id == project_id]
        return project.model_copy(
            update={
                "corpus_count": len(corpora),
                "source_count": len(sources),
                "included_source_count": sum(item.status == "included" for item in sources),
            }
        )

    async def create_corpus(self, project_id: str, name: str, description: str = "") -> Corpus:
        if project_id not in self.projects:
            raise KeyError(project_id)
        if any(
            c.project_id == project_id and c.name.casefold() == name.strip().casefold()
            for c in self.corpora.values()
        ):
            raise LibraryConflictError("该项目中已存在同名资料库")
        now = datetime.now(UTC)
        corpus = Corpus(
            id=str(uuid4()),
            project_id=project_id,
            name=name.strip(),
            description=description.strip(),
            created_at=now,
            updated_at=now,
        )
        self.corpora[corpus.id] = corpus
        self.projects[project_id] = self.projects[project_id].model_copy(update={"updated_at": now})
        return corpus.model_copy(deep=True)

    async def list_corpora(self, project_id: str) -> list[Corpus]:
        result = []
        for corpus in self.corpora.values():
            if corpus.project_id == project_id:
                result.append(
                    corpus.model_copy(
                        update={
                            "source_count": sum(
                                s.corpus_id == corpus.id for s in self.sources.values()
                            )
                        }
                    )
                )
        return result

    async def add_source(
        self,
        *,
        project_id: str,
        corpus_id: str,
        title: str,
        kind: str,
        status: str,
        origin_url: str,
        mime_type: str,
        content_hash: str,
        char_count: int,
        metadata: dict[str, object],
        chunks: list[dict[str, object]],
    ) -> LibrarySource:
        corpus = self.corpora.get(corpus_id)
        if corpus is None or corpus.project_id != project_id:
            raise KeyError(corpus_id)
        if any(
            s.corpus_id == corpus_id and s.content_hash == content_hash
            for s in self.sources.values()
        ):
            raise LibraryConflictError("相同内容已经导入该资料库")
        now = datetime.now(UTC)
        source_id = str(uuid4())
        raw_chunks = list(chunks)
        source = LibrarySource(
            id=source_id,
            project_id=project_id,
            corpus_id=corpus_id,
            title=title,
            kind=kind,  # type: ignore[arg-type]
            status=status,  # type: ignore[arg-type]
            origin_url=origin_url,
            mime_type=mime_type,
            content_hash=content_hash,
            char_count=char_count,
            chunk_count=len(raw_chunks),
            metadata=metadata,
            created_at=now,
            updated_at=now,
        )
        self.sources[source_id] = source
        self.chunks[source_id] = [
            SourceChunk(id=str(uuid4()), source_id=source_id, **chunk) for chunk in raw_chunks
        ]
        self.projects[project_id] = self.projects[project_id].model_copy(update={"updated_at": now})
        return source.model_copy(deep=True)

    async def list_sources(
        self, project_id: str, corpus_id: str | None = None
    ) -> list[LibrarySource]:
        return [
            s.model_copy(deep=True)
            for s in self.sources.values()
            if s.project_id == project_id and (corpus_id is None or s.corpus_id == corpus_id)
        ]

    async def get_source(self, source_id: str) -> LibrarySource | None:
        source = self.sources.get(source_id)
        return source.model_copy(deep=True) if source else None

    async def list_chunks(self, source_id: str) -> list[SourceChunk]:
        return [chunk.model_copy(deep=True) for chunk in self.chunks.get(source_id, [])]

    async def set_source_status(self, source_id: str, status: str) -> LibrarySource | None:
        source = self.sources.get(source_id)
        if source is None:
            return None
        updated = source.model_copy(update={"status": status, "updated_at": datetime.now(UTC)})
        self.sources[source_id] = updated
        return updated.model_copy(deep=True)

    async def delete_source(self, source_id: str) -> bool:
        if source_id not in self.sources:
            return False
        del self.sources[source_id]
        self.chunks.pop(source_id, None)
        return True

    async def update_project(
        self, project_id: str, name: str, description: str | None
    ) -> Project:
        project = self.projects.get(project_id)
        if project is None:
            raise KeyError(project_id)
        cleaned = name.strip()
        if any(
            p.id != project_id
            and p.owner_id == project.owner_id
            and p.name.casefold() == cleaned.casefold()
            for p in self.projects.values()
        ):
            raise LibraryConflictError("同名研究项目已存在")
        self.projects[project_id] = project.model_copy(
            update={
                "name": cleaned,
                "description": project.description if description is None else description.strip(),
                "updated_at": datetime.now(UTC),
            }
        )
        updated = await self.get_project(project_id)
        assert updated is not None
        return updated

    def _drop_sources(self, predicate: Callable[[LibrarySource], bool]) -> None:
        for source_id in [s.id for s in self.sources.values() if predicate(s)]:
            del self.sources[source_id]
            self.chunks.pop(source_id, None)

    async def delete_project(self, project_id: str) -> bool:
        if self.projects.pop(project_id, None) is None:
            return False
        for corpus_id in [c.id for c in self.corpora.values() if c.project_id == project_id]:
            del self.corpora[corpus_id]
        self._drop_sources(lambda s: s.project_id == project_id)
        return True

    async def update_corpus(
        self, project_id: str, corpus_id: str, name: str, description: str | None
    ) -> Corpus:
        corpus = self.corpora.get(corpus_id)
        if corpus is None or corpus.project_id != project_id:
            raise KeyError(corpus_id)
        cleaned = name.strip()
        if any(
            c.id != corpus_id
            and c.project_id == project_id
            and c.name.casefold() == cleaned.casefold()
            for c in self.corpora.values()
        ):
            raise LibraryConflictError("该项目中已存在同名资料库")
        now = datetime.now(UTC)
        updated = corpus.model_copy(
            update={
                "name": cleaned,
                "description": corpus.description if description is None else description.strip(),
                "updated_at": now,
            }
        )
        self.corpora[corpus_id] = updated
        self.projects[project_id] = self.projects[project_id].model_copy(update={"updated_at": now})
        return updated.model_copy(
            update={"source_count": sum(s.corpus_id == corpus_id for s in self.sources.values())}
        )

    async def delete_corpus(self, project_id: str, corpus_id: str) -> bool:
        corpus = self.corpora.get(corpus_id)
        if corpus is None or corpus.project_id != project_id:
            return False
        del self.corpora[corpus_id]
        self._drop_sources(lambda s: s.corpus_id == corpus_id)
        self.projects[project_id] = self.projects[project_id].model_copy(
            update={"updated_at": datetime.now(UTC)}
        )
        return True

    async def search_chunks(
        self, project_id: str, *, owner_id: str | None = None, limit: int = 5000,
        query: str | None = None,
    ) -> list[SearchChunk]:
        project = self.projects.get(project_id)
        if project is None or (owner_id is not None and project.owner_id != owner_id):
            return []
        result: list[SearchChunk] = []
        for source in self.sources.values():
            if source.project_id != project_id or source.status != "included":
                continue
            result.extend(
                SearchChunk(
                    **chunk.model_dump(),
                    project_id=project_id,
                    source_title=source.title,
                    source_kind=source.kind,
                    origin_url=source.origin_url,
                )
                for chunk in self.chunks.get(source.id, [])
            )
        if query is not None:
            from .search import _terms

            terms = _terms(query)
            def candidate_score(chunk: SearchChunk) -> int:
                return sum(
                    3 * (term in chunk.source_title.lower())
                    + 2 * (term in chunk.section.lower())
                    + (term in chunk.content.lower())
                    for term in terms
                )
            scored = [(candidate_score(chunk), chunk) for chunk in result]
            scored.sort(key=lambda pair: (-pair[0], pair[1].source_id, pair[1].ordinal))
            result = [chunk for score, chunk in scored if score > 0]
        return result[:limit]


