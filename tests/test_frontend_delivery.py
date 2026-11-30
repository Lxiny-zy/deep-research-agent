"""Frontend asset delivery, compression, and Cache-Control header contracts."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse
from httpx import ASGITransport

from deep_research import api
from deep_research.config import Settings
from deep_research.observability import Event
from deep_research.persistence.memory_repository import InMemoryRepository


def _client(app: FastAPI = api.app) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


@pytest.mark.asyncio
async def test_index_and_spa_fallback_cache_control_gzip_and_security_headers(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dist_dir = tmp_path / "dist"
    dist_dir.mkdir()
    index_html = dist_dir / "index.html"
    # Exceed GZipMiddleware minimum_size=1024 so HTML is compressed when requested.
    payload = (
        "<!doctype html><html><body>" + ("<p>deep research spa shell</p>" * 80) + "</body></html>"
    )
    index_html.write_text(payload, encoding="utf-8", newline="\n")
    favicon = dist_dir / "favicon.svg"
    favicon.write_text("<svg xmlns='http://www.w3.org/2000/svg'/>", encoding="utf-8")

    monkeypatch.setattr(api, "_FRONTEND_DIST", index_html)
    api._read_frontend.cache_clear()

    async with _client() as client:
        for path in ("/", "/history", "/runs/demo-run-123"):
            res = await client.get(path, headers={"Accept-Encoding": "gzip"})
            assert res.status_code == 200
            assert res.headers.get("cache-control") == "no-cache"
            assert res.headers.get("content-encoding") == "gzip"
            assert "content-security-policy" in res.headers
            assert res.headers.get("x-content-type-options") == "nosniff"
            assert res.headers.get("x-request-id")
            assert "deep research spa shell" in res.text

        static_res = await client.get("/favicon.svg")
        assert static_res.status_code == 200
        assert static_res.headers.get("cache-control") == "public, max-age=3600"
        assert static_res.headers.get("x-content-type-options") == "nosniff"
        assert static_res.headers.get("x-request-id")


@pytest.mark.asyncio
async def test_frontend_assets_cache_control_and_gzip(tmp_path: Path) -> None:
    assets_dir = tmp_path / "assets"
    cmaps_dir = assets_dir / "pdfjs" / "cmaps"
    cmaps_dir.mkdir(parents=True)

    js_asset = assets_dir / "index-test.js"
    js_body = "export const message = " + repr("deep-research-bundle-" * 120) + ";\n"
    js_asset.write_text(js_body, encoding="utf-8", newline="\n")

    cmap_asset = cmaps_dir / "test.bcmap"
    cmap_asset.write_bytes(b"CMAP" * 512)

    test_app = FastAPI()
    test_app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)
    test_app.mount(
        "/assets",
        api._FrontendAssetsStaticFiles(directory=str(assets_dir)),
        name="assets",
    )

    async with _client(test_app) as client:
        js_res = await client.get("/assets/index-test.js", headers={"Accept-Encoding": "gzip"})
        assert js_res.status_code == 200
        assert js_res.headers.get("cache-control") == "public, max-age=31536000, immutable"
        assert js_res.headers.get("content-encoding") == "gzip"
        assert js_res.text == js_body

        cmap_res = await client.get(
            "/assets/pdfjs/cmaps/test.bcmap",
            headers={"Accept-Encoding": "gzip"},
        )
        assert cmap_res.status_code == 200
        assert cmap_res.headers.get("cache-control") == "public, max-age=604800"
        assert cmap_res.content == b"CMAP" * 512


@pytest.mark.asyncio
async def test_sse_event_stream_is_not_gzip_compressed(monkeypatch: pytest.MonkeyPatch) -> None:
    repo = InMemoryRepository()
    run_id = await repo.create_run("gzip sse check")
    await repo.append_events(
        run_id,
        [
            Event(
                type="info",
                stage="planning",
                message="streaming payload " * 120,
            )
        ],
    )
    await repo.set_status(run_id, "done")

    monkeypatch.setattr(api.app.state, "repo", repo, raising=False)
    monkeypatch.setattr(api.app.state, "live", {}, raising=False)
    monkeypatch.setattr(api.app.state, "settings", Settings(api_key=""), raising=False)
    # 不继承其他测试遗留的目录库（其运行时配置表可能已随引擎关闭）
    monkeypatch.setattr(api.app.state, "catalog", None, raising=False)

    async with _client() as client:
        res = await client.get(
            f"/api/runs/{run_id}/stream",
            headers={"Accept-Encoding": "gzip"},
        )
        assert res.status_code == 200
        assert res.headers.get("content-type", "").startswith("text/event-stream")
        assert "content-encoding" not in res.headers
        assert "streaming payload" in res.text
        assert res.headers.get("x-request-id")


@pytest.mark.asyncio
async def test_streaming_sse_middleware_excludes_event_stream() -> None:
    test_app = FastAPI()
    test_app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=5)

    @test_app.get("/sse")
    async def sse_endpoint() -> StreamingResponse:
        async def generate() -> AsyncIterator[str]:
            yield f"data: {'event-chunk-' * 150}\n\n"

        return StreamingResponse(generate(), media_type="text/event-stream")

    async with _client(test_app) as client:
        res = await client.get("/sse", headers={"Accept-Encoding": "gzip"})
        assert res.status_code == 200
        assert res.headers.get("content-type", "").startswith("text/event-stream")
        assert "content-encoding" not in res.headers
        assert "event-chunk-" in res.text
