"""Replay named historical acceptance inputs through the deployed Aliyun HTTP service."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import time
from pathlib import Path
from urllib.parse import quote

import httpx

BASELINES = {
    "dataAnalysis": "9b34e665", "paperRead": "a8ab78b2", "peerReview": "4ef1eac4",
    "litReview": "7eaaf8db", "autoResearch": "7066ff0b", "slides": "7afa2afb",
    "mindmap": "ad1df3d8",
}
TERMINAL = {"done", "needs_review", "error", "cancelled"}


def remote_access() -> dict[str, str]:
    # Credentials are captured directly into process memory and never logged or saved.
    script = """set -eu
docker exec deep-research-agent-api-1 python -c '
import os,json
key=os.environ.get("API_KEY", "")
if not key:
    entries=json.loads(os.environ.get("DR_API_KEYS", "[]"))
    key=next((item["key"] for item in entries if item.get("role")=="admin"), "")
print(json.dumps({"key":key}))
' < /dev/null
docker inspect deep-research-agent-api-1 \\
    --format '{{index .Config.Labels "org.science-research.snapshot"}}' < /dev/null
"""
    result = subprocess.run(
        ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
         "-o", "ConnectTimeout=15", "Aliyun", "bash", "-s"],
        input=script.encode(), capture_output=True, timeout=60,
    )
    if result.returncode:
        raise RuntimeError("Read-only SSH credential retrieval failed")
    lines = result.stdout.decode().splitlines()
    key = json.loads(lines[0])["key"]
    if not key:
        raise RuntimeError("No administrator credential is configured")
    return {"key": key, "snapshot": lines[1]}


def save(path: Path, value: object) -> None:
    temporary = path.with_suffix(path.suffix + ".new")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def collect(client: httpx.Client, output: Path) -> None:
    listing = client.get("/api/runs", params={"limit": 200}).raise_for_status().json()
    for template, prefix in BASELINES.items():
        matches = [row for row in listing if row["id"].startswith(prefix)]
        if len(matches) != 1:
            raise RuntimeError(f"Acceptance baseline is not uniquely identified: {template}")
        run_id = matches[0]["id"]
        detail = client.get(f"/api/runs/{run_id}").raise_for_status().json()
        scratch = detail["orchestration"]["checkpoint"]["scratch"]
        contract = scratch["task_contract"]
        if contract["template"] != template:
            raise RuntimeError(f"Baseline template mismatch: {template}")
        request = {
            "query": detail["query"], "template": template,
            "strategy": contract["strategy"], "tier": contract["tier"], "clarified": True,
        }
        if scratch.get("attachments"):
            request["attachments"] = scratch["attachments"]
        if template == "dataAnalysis":
            request["dataset"] = contract["dataset_csv"]
        save(output / f"{template}-input.json", {
            "baseline_run_id": run_id, "baseline_status": detail["status"],
            "baseline_elapsed": detail["elapsed"], "baseline_tokens": detail["total_tokens"],
            "request": request,
        })
        print(f"Collected {template} baseline {run_id[:8]}", flush=True)


def run_case(client: httpx.Client, output: Path, template: str, snapshot: str) -> None:
    case = output / template
    case.mkdir(exist_ok=True)
    original = json.loads((output / f"{template}-input.json").read_text(encoding="utf-8"))
    key = f"accept-{snapshot[:12]}-{template}"
    response = client.post(
        "/api/runs", json=original["request"], headers={"Idempotency-Key": key},
    ).raise_for_status()
    run_id = response.json()["run_id"]
    state = {"run_id": run_id, "snapshot_id": snapshot, "template": template, "status": "pending"}
    save(case / "state.json", state)
    print(f"Accepted {template}: {run_id}", flush=True)
    while True:
        try:
            listing = client.get("/api/runs", params={"limit": 200}).raise_for_status().json()
        except httpx.HTTPError as exc:
            print(f"Observation will retry: {type(exc).__name__}", flush=True)
            time.sleep(15)
            continue
        matches = [item for item in listing if item["id"] == run_id]
        if len(matches) != 1:
            raise RuntimeError("The accepted task handle is missing from current server state")
        item = matches[0]
        state.update(
            status=item["status"], tokens=item.get("total_tokens"), elapsed=item.get("elapsed"),
        )
        save(case / "state.json", state)
        print(f"{template} {item['status']}; tokens={state['tokens']}; elapsed={state['elapsed']}",
              flush=True)
        if item["status"] in TERMINAL:
            break
        time.sleep(30)
    detail = client.get(f"/api/runs/{run_id}").raise_for_status().json()
    save(case / "detail.json", detail)
    if not detail.get("report"):
        return
    bundle_response = client.get(f"/api/runs/{run_id}/deliverables")
    save(case / "delivery-response.json", {
        "status_code": bundle_response.status_code, "body": bundle_response.json(),
    })
    bundle_response.raise_for_status()
    bundle = bundle_response.json()
    checked = []
    for item in bundle["items"]:
        if not item.get("available"):
            checked.append({"name": item["name"], "available": False})
            continue
        name = item["name"]
        target = (case / name).resolve()
        if Path(name).is_absolute() or not target.is_relative_to(case.resolve()):
            raise RuntimeError("Unexpected delivery filename")
        download = client.get(f"/api/runs/{run_id}/deliverables/{quote(name, safe='')}")
        download.raise_for_status()
        digest = hashlib.sha256(download.content).hexdigest()
        if digest != item["sha256"]:
            raise RuntimeError("Downloaded delivery bytes differ from their registered digest")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(download.content)
        checked.append({"name": name, "available": True, "sha256": digest,
                        "bytes": len(download.content)})
    save(case / "downloads.json", checked)
    print(f"Downloaded and verified {len(checked)} registered {template} files", flush=True)


def run_question(client: httpx.Client, output: Path, mode: str, snapshot: str) -> None:
    case = output / f"qa-{mode}"
    case.mkdir(exist_ok=True)
    state_path = case / "state.json"
    if state_path.exists():
        state = json.loads(state_path.read_text(encoding="utf-8"))
        if state["snapshot_id"] != snapshot:
            raise RuntimeError("The existing QA acceptance belongs to another source snapshot")
    else:
        conversation = client.post("/api/qa/conversations", json={
            "title": f"20261116 学术问答验收（{mode}）",
        }).raise_for_status().json()
        state = {"conversation_id": conversation["id"], "snapshot_id": snapshot}
        save(state_path, state)
    conversation_id = state["conversation_id"]
    question = "为什么相关关系不能单独用于推断因果关系？请说明主要理由和适用边界。"
    payload = {
        "query": question, "answer_mode": mode,
        "sources": ["web"] if mode == "verified" else [],
        "request_id": f"accept-{snapshot[:12]}-qa-{mode}",
    }
    save(case / "request.json", payload)
    with client.stream(
        "POST", f"/api/qa/conversations/{conversation_id}/messages/stream", json=payload,
    ) as stream:
        stream.raise_for_status()
        for line in stream.iter_lines():
            if line.startswith("data:"):
                event = json.loads(line[5:])
                if event.get("type") == "status":
                    print(f"QA {mode}: {event.get('message', '')}", flush=True)
    result = client.get(f"/api/qa/conversations/{conversation_id}").raise_for_status().json()
    save(case / "conversation.json", result)
    message = next(
        item for item in result["messages"] if item.get("request_id") == payload["request_id"]
    )
    state.update(status=message["status"], answer_chars=len(message["answer"]))
    save(state_path, state)
    print(f"QA {mode} {state['status']}; answer_chars={state['answer_chars']}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authorized-ssh", choices=["Aliyun"], required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--collect", action="store_true")
    parser.add_argument("--case", choices=list(BASELINES))
    parser.add_argument("--qa", choices=["direct", "verified"])
    parser.add_argument("--snapshot")
    args = parser.parse_args()
    if (args.case or args.qa) and not args.snapshot:
        raise ValueError("Real-model acceptance requires a deployed source snapshot identity")
    args.output.mkdir(parents=True, exist_ok=True)
    access = remote_access()
    if (args.case or args.qa) and access["snapshot"] != args.snapshot:
        raise RuntimeError("The deployed source snapshot does not match this acceptance run")
    with httpx.Client(
        base_url="https://search.lxinyer.com", timeout=120,
        headers={"Authorization": f"Bearer {access['key']}"},
    ) as client:
        if args.collect:
            collect(client, args.output)
        if args.case:
            run_case(client, args.output, args.case, args.snapshot)
        if args.qa:
            run_question(client, args.output, args.qa, args.snapshot)


if __name__ == "__main__":
    main()
