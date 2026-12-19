"""交付前自动重试某个格式失败，只影响这个格式，不能把整个任务判为出错。"""

from deep_research.render_queue import RenderFailed
from tests.test_completion_auto_repair import run_fixture


async def test_automatic_format_retry_crash_keeps_task_and_other_files(
    settings, monkeypatch, cooperative_render
):
    from deep_research import render_service
    from deep_research.workbench.delivery import pdf

    def broken_pdf(*args, **kwargs):
        raise RuntimeError("temporary PDF failure")

    async def crashed_retry(self, *args, automatic=False, **kwargs):
        # 子进程连续被杀后渲染队列给出的终态失败。
        raise RenderFailed("job", {"message": "渲染子进程被终止", "code": "render_failed"})

    monkeypatch.setattr(pdf, "render_pdf", broken_pdf)
    monkeypatch.setattr(render_service.RenderService, "retry", crashed_retry)
    repo, run_id, model, _ = await run_fixture(settings, broken=False, formats=["md", "pdf"])
    detail = await repo.get_run(run_id)
    assert detail.status == "needs_review", detail.status
    state = detail.orchestration.checkpoint["scratch"]["_completion_repair"]
    assert state["formats"]["pdf"]["status"] == "failed"
    assert state["status"] == "complete"
    completion = detail.completion or detail.orchestration.checkpoint["scratch"]["_completion"]
    assert completion["status"] == "needs_review"
    assert any("PDF" in issue for issue in completion["issues"])
