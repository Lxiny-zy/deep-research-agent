#!/usr/bin/env python3
"""Check that a repair batch only touches the files its plan card allows.

Usage (from anywhere inside the repo):
    python docs/review/gemini-overhaul-2026-12-06/scope_check.py snapshot A1
    ...make the batch's changes...
    python docs/review/gemini-overhaul-2026-12-06/scope_check.py check A1
    python docs/review/gemini-overhaul-2026-12-06/scope_check.py since-baseline

How it works:
- `snapshot <BATCH>` hashes the whole working tree (tracked + untracked, honoring
  .gitignore) into a git tree object through a *temporary* index file. The real
  index/staging area, HEAD and branches are never touched. The tree hash is saved
  to `.scope/<BATCH>.start` next to this script.
- `check <BATCH>` hashes the working tree again, diffs it against the saved
  snapshot, and compares the changed paths with the allowed list written in
  00-EXECUTION-PLAN.md between `<!-- scope:<BATCH> -->` and `<!-- /scope -->`.
  Paths outside the list are reported as OUT OF SCOPE and the exit code is 1.
- `since-baseline` lists everything changed since the pre-repair baseline tree
  (the Gemini overhaul state captured on 2026-12-06).
- `restore <BATCH|baseline> <path>...` writes files back exactly as they were in a
  batch snapshot (or in the pre-repair baseline). Use this instead of
  `git checkout -- <file>` / `git restore`, which would reset to HEAD and wipe the
  uncommitted Gemini overhaul.
- `pin` stores the baseline tree under refs/review/gemini-baseline so `git gc`
  cannot prune it (creates a commit object and a ref outside refs/heads; it does
  not create or move any branch).

Allowed-list syntax inside a scope block: one path per line, optionally wrapped in
backticks and/or prefixed with "- ". Shell-style globs (`*`, `**`, `?`) work.
"""

from __future__ import annotations

import fnmatch
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PLAN = HERE / "00-EXECUTION-PLAN.md"
STATE = HERE / ".scope"
BASELINE_TREE = "70ca1582c1c69af8eff6534f81ca382ff1679058"
BASELINE_REF = "refs/review/gemini-baseline"
# Paths every batch may touch (progress bookkeeping).
ALWAYS_ALLOWED = (
    "docs/IMPROVEMENT_PLAN.md",
    "docs/validation/optimization-alignment.jsonl",
    "docs/review/gemini-overhaul-2026-12-06/**",
)
# Never part of a snapshot (the review folder itself changes while you work).
SNAPSHOT_EXCLUDES = (":!docs/review/gemini-overhaul-2026-12-06",)


def git(*args: str, env: dict[str, str] | None = None) -> str:
    result = subprocess.run(
        ["git", *args], cwd=repo_root(), env=env, check=True,
        capture_output=True, text=True, encoding="utf-8",
    )
    return result.stdout.strip()


_ROOT: Path | None = None


def repo_root() -> Path:
    global _ROOT
    if _ROOT is None:
        out = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"], cwd=HERE, check=True,
            capture_output=True, text=True,
        ).stdout.strip()
        _ROOT = Path(out)
    return _ROOT


def working_tree_hash() -> str:
    fd, index_path = tempfile.mkstemp(prefix="scope-index-")
    os.close(fd)
    os.unlink(index_path)  # git wants to create it itself
    env = dict(os.environ, GIT_INDEX_FILE=index_path)
    try:
        git("read-tree", "HEAD", env=env)
        git("add", "-A", "--", ".", *SNAPSHOT_EXCLUDES, env=env)
        return git("write-tree", env=env)
    finally:
        if os.path.exists(index_path):
            os.unlink(index_path)


def changed_paths(start: str, end: str) -> list[str]:
    out = git("diff", "--name-only", "--no-renames", start, end, "--", ".", *SNAPSHOT_EXCLUDES)
    return [line for line in out.splitlines() if line]


def allowed_for(batch: str) -> list[str]:
    text = PLAN.read_text(encoding="utf-8")
    pattern = re.compile(
        rf"<!--\s*scope:{re.escape(batch)}\s*-->(.*?)<!--\s*/scope\s*-->", re.S
    )
    blocks = pattern.findall(text)
    if not blocks:
        sys.exit(f"No scope block for batch {batch!r} in {PLAN.name}")
    paths: list[str] = []
    for block in blocks:
        for raw in block.splitlines():
            line = raw.strip()
            if not line or line.startswith(("```", "#", "<!--")):
                continue
            line = line.lstrip("-* ").strip()
            line = line.split("  ")[0].split("（")[0].split(" (")[0].strip()
            line = line.strip("`").strip()
            if line:
                paths.append(line.replace("\\", "/"))
    return paths


def matches(path: str, patterns: list[str] | tuple[str, ...]) -> bool:
    for pat in patterns:
        if path == pat or fnmatch.fnmatch(path, pat):
            return True
        if pat.endswith("/**") and path.startswith(pat[:-3] + "/"):
            return True
    return False


def cmd_snapshot(batch: str) -> None:
    STATE.mkdir(exist_ok=True)
    tree = working_tree_hash()
    (STATE / f"{batch}.start").write_text(tree + "\n", encoding="utf-8")
    print(f"[{batch}] snapshot tree {tree}")


def cmd_check(batch: str) -> int:
    start_file = STATE / f"{batch}.start"
    if not start_file.exists():
        sys.exit(f"Run `snapshot {batch}` before starting the batch.")
    start = start_file.read_text(encoding="utf-8").strip()
    end = working_tree_hash()
    allowed = allowed_for(batch)
    changed = changed_paths(start, end)
    out_of_scope = [p for p in changed if not matches(p, allowed) and not matches(p, ALWAYS_ALLOWED)]
    untouched = [p for p in allowed if "*" not in p and p not in changed]
    print(f"[{batch}] snapshot {start[:12]} -> now {end[:12]}; {len(changed)} file(s) changed")
    for p in changed:
        flag = "OUT OF SCOPE" if p in out_of_scope else "ok"
        print(f"  {flag:>12}  {p}")
    if untouched:
        print("  planned but untouched (fine if intended; note it in the progress log):")
        for p in untouched:
            print(f"                {p}")
    if out_of_scope:
        print(f"\n{len(out_of_scope)} file(s) outside the plan. Revert them, or record the "
              "deviation and its reason in the progress log before continuing.")
        return 1
    print("\nScope OK.")
    return 0


def cmd_since_baseline() -> None:
    end = working_tree_hash()
    for p in changed_paths(BASELINE_TREE, end):
        print(p)


def cmd_restore(source: str, paths: list[str]) -> None:
    """Restore files from a batch snapshot (or `baseline`) without touching git state.

    Never use `git checkout -- <file>` / `git restore` to undo a batch edit: the
    Gemini overhaul is uncommitted, so those commands reset the file to HEAD and
    silently discard the overhaul's changes too.
    """
    if source == "baseline":
        tree = BASELINE_TREE
    else:
        start_file = STATE / f"{source}.start"
        if not start_file.exists():
            sys.exit(f"No snapshot for {source!r}")
        tree = start_file.read_text(encoding="utf-8").strip()
    root = repo_root()
    for rel in paths:
        rel = rel.replace("\\", "/")
        target = root / rel
        exists = subprocess.run(
            ["git", "cat-file", "-e", f"{tree}:{rel}"], cwd=root, capture_output=True
        ).returncode == 0
        if not exists:
            if target.exists():
                target.unlink()
                print(f"removed {rel} (absent in snapshot {tree[:12]})")
            continue
        blob = subprocess.run(
            ["git", "cat-file", "blob", f"{tree}:{rel}"], cwd=root, check=True,
            capture_output=True,
        ).stdout
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(blob)
        print(f"restored {rel} from {tree[:12]}")


def cmd_pin() -> None:
    commit = git("commit-tree", BASELINE_TREE, "-p", "HEAD", "-m",
                 "review baseline: Gemini overhaul working tree 2026-12-06")
    git("update-ref", BASELINE_REF, commit)
    print(f"{BASELINE_REF} -> {commit} (tree {BASELINE_TREE})")


def main(argv: list[str]) -> int:
    if len(argv) >= 2 and argv[0] == "snapshot":
        cmd_snapshot(argv[1])
        return 0
    if len(argv) >= 2 and argv[0] == "check":
        return cmd_check(argv[1])
    if argv[:1] == ["since-baseline"]:
        cmd_since_baseline()
        return 0
    if len(argv) >= 3 and argv[0] == "restore":
        cmd_restore(argv[1], argv[2:])
        return 0
    if argv[:1] == ["pin"]:
        cmd_pin()
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
