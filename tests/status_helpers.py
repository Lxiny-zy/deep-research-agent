"""Test-only status fixtures that bypass the guarded ``set_status`` transitions.

``set_status`` refuses to move a finished or cancelling run back to ``running``
(or to ``error``).  Tests that need such a state as a *fixture* write the
record directly instead of weakening the production precondition.
"""

from __future__ import annotations

from sqlalchemy import update

from deep_research.persistence import orm
from deep_research.persistence.memory_repository import InMemoryRepository


async def force_status(repo, run_id: str, status: str) -> None:  # noqa: ANN001
    if isinstance(repo, InMemoryRepository):
        repo._runs[run_id].status = status
        return
    async with repo._sm() as session, session.begin():
        await session.execute(
            update(orm.ResearchRun).where(orm.ResearchRun.id == run_id).values(status=status)
        )
