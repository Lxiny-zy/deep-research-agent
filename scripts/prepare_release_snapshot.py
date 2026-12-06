"""Package an explicit source snapshot and locally built frontend without credentials."""

from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import tarfile
from datetime import UTC, datetime
from pathlib import Path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--base-image", required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    if not (root / "frontend/dist/index.html").is_file():
        raise RuntimeError("Build the frontend before preparing the release")
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    paths: set[Path] = set()
    for folder in (
        "deep_research", "alembic", "scripts", "tests", "frontend/src",
        "frontend/scripts", "frontend/public", "frontend/dist", "framework/skills",
    ):
        paths.update(
            p for p in (root / folder).rglob("*")
            if p.is_file() and not p.is_symlink()
            and "__pycache__" not in p.parts and p.suffix not in {".pyc", ".pyo"}
        )
    for name in (
        "LICENSE", "README.md", "pyproject.toml", "alembic.ini", "Dockerfile",
        "requirements.txt", "requirements.lock", "requirements-pdf.lock",
        "requirements-workbench.lock", "framework/06_global_rules.md",
        "frontend/package.json", "frontend/package-lock.json", "frontend/index.html",
        "frontend/tsconfig.json", "frontend/vite.config.ts", "frontend/eslint.config.js",
    ):
        path = root / name
        if path.is_file():
            paths.add(path)
    manifest = {
        "created_at": datetime.now(UTC).isoformat(),
        "base_commit": subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=root, text=True,
        ).strip(),
        "runtime_base_image": args.base_image,
        "source_sha256": {
            p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in sorted(paths)
        },
    }
    identity = hashlib.sha256(
        json.dumps(manifest["source_sha256"], sort_keys=True).encode()
    ).hexdigest()
    manifest["snapshot_id"] = identity
    (output / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8",
    )
    dockerfile = (
        f"FROM {args.base_image}\n"
        "COPY --chown=10001:10001 deep_research /app/deep_research\n"
        "COPY --chown=10001:10001 alembic /app/alembic\n"
        "COPY --chown=10001:10001 alembic.ini /app/alembic.ini\n"
        "COPY --chown=10001:10001 frontend/dist /app/frontend/dist\n"
        "COPY --chown=10001:10001 framework/skills /app/framework/skills\n"
        "COPY --chown=10001:10001 framework/06_global_rules.md /app/framework/06_global_rules.md\n"
        f'LABEL org.science-research.snapshot="{identity}"\n'
    )
    (output / "Dockerfile.snapshot").write_text(dockerfile, encoding="utf-8")
    archive = output / "source.tar.gz"
    with tarfile.open(archive, "w:gz") as package:
        for path in sorted(paths):
            package.add(path, arcname=path.relative_to(root).as_posix(), recursive=False)
        package.add(output / "manifest.json", arcname="release-manifest.json")
        package.add(output / "Dockerfile.snapshot", arcname="Dockerfile.snapshot")
    archive_sha = hashlib.sha256(archive.read_bytes()).hexdigest()
    (output / "archive.json").write_text(json.dumps({
        "snapshot_id": identity, "archive_sha256": archive_sha,
        "archive_bytes": archive.stat().st_size,
    }, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"snapshot_id": identity, "archive_bytes": archive.stat().st_size}))


if __name__ == "__main__":
    main()
