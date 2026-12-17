"""Run the activation shell locally with a fake Docker CLI and no SSH."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from scripts import deploy_snapshot_aliyun as deploy

_ROOT = "/www/wwwroot/deep-research-agent-deploy/"
_OLD = "deep-research-agent:snapshot-" + "a" * 12
_NEW = "deep-research-agent:snapshot-" + "b" * 12
_MOCK = r"""
old_id=sha256:$(printf '1%.0s' {1..64})
new_id=sha256:$(printf '2%.0s' {1..64})
docker() {
    echo "$*" >> calls
    case "$*" in
        'compose up --help')
            [[ $scenario != help_error ]] || return 22
            [[ $scenario == no_wait ]] || echo '      --wait            Wait until healthy'
            [[ $scenario == no_timeout ]] || echo '      --wait-timeout int   Timeout'
            echo '      --other           See --wait and --wait-timeout' ;;
        *psql*)
            if [[ $scenario == active || ($scenario == late && -f database-before.sql.gz) ]]; then
                echo 1
            else echo 0; fi ;;
        *pg_dump*) [[ $scenario != backup ]] && echo dump ;;
        'compose '*' up '*) [[ $scenario != compose ]] && touch switched ;;
        'exec -i '*' python '*) cat >/dev/null; [[ $scenario != smoke ]] ;;
        'ps '*)
            echo api
            if [[ $scenario == stopped || $scenario == incomplete ]]; then echo stopped; fi ;;
        'image inspect '*org.science-research.snapshot*) printf 'b%.0s' {1..64} ;;
        'image inspect '*"$old_tag"*)
            if [[ $scenario == moved ]]; then echo "$new_id"; else echo "$old_id"; fi ;;
        'image inspect '*) echo "$new_id" ;;
        'inspect '*stopped*) echo "$new_id"; [[ $scenario == incomplete ]] || echo "$old_id" ;;
        'inspect '*State.Health*)
            if [[ $scenario == unhealthy ]]; then echo 'unhealthy 0'
            elif [[ $scenario == restarted ]]; then echo 'healthy 1'
            else echo 'healthy 0'; fi ;;
        'inspect '*Config.Image*)
            if [[ -e switched || $scenario == same ]]; then echo "$new_tag"
            elif [[ $scenario == foreign ]]; then echo other:latest
            else echo "$old_tag"; fi ;;
        'inspect '*)
            if [[ ($scenario != wrong && -e switched) || $scenario == same ]]; then echo "$new_id"
            else echo "$old_id"; fi ;;
        'image rm '*|'tag '*) : ;;
        *) echo "Unexpected Docker command: $*" >&2; exit 80 ;;
    esac
}
"""


@pytest.mark.parametrize(
    "scenario",
    [
        "ok",
        "no_wait",
        "no_timeout",
        "help_error",
        "active",
        "late",
        "backup",
        "compose",
        "incomplete",
        "restarted",
        "wrong",
        "unhealthy",
        "smoke",
        "moved",
        "stopped",
        "same",
        "foreign",
    ],
)
def test_activation_only_retires_an_unused_previous_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, scenario: str
) -> None:
    git = shutil.which("git") if os.name == "nt" else None
    bash = Path(git).parents[1] / "bin/bash.exe" if git else Path(shutil.which("bash") or "")
    if not bash.is_file() or (os.name == "nt" and not git):
        pytest.skip("The deployment script requires Bash")
    (tmp_path / "archive.json").write_text(json.dumps({"snapshot_id": "b" * 64}))
    (tmp_path / "previous-compose.txt").write_text("./previous.yml\n")
    (tmp_path / "previous.yml").touch()
    for idx in range(3):
        old_dir = tmp_path / f"no-task-quota-old-{idx}"
        old_dir.mkdir()
        (old_dir / "image.yml").write_text("services:\n  api:\n    image: x\n")
        (old_dir / "source.tar.gz").write_bytes(b"tar")
        (old_dir / "deep_research").mkdir()
        (old_dir / "deep_research" / "mod.py").write_text("x = 1\n")
        db_bak = old_dir / "database-before.sql.gz"
        db_bak.write_bytes(b"db")
        os.utime(db_bak, (1_700_000_000 + idx * 60, 1_700_000_000 + idx * 60))
    scripts: list[str] = []
    monkeypatch.setattr(deploy, "ssh", lambda alias, script: scripts.append(script))
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "deploy",
            "--authorized-ssh",
            "Aliyun",
            "--snapshot",
            str(tmp_path),
            "--staging",
            _ROOT + "no-task-quota-local",
            "--phase",
            "activate",
        ],
    )
    deploy.main()
    (script,) = scripts
    # Redirect only the absolute staging/compose paths to the temporary sandbox.
    script = script.replace(_ROOT + "no-task-quota-local", ".")
    script = script.replace(_ROOT + "*", "./*")
    result = subprocess.run(
        [bash, "--noprofile", "--norc", "-s"],
        input=(_MOCK + script).encode(),
        env={**os.environ, "old_tag": _OLD, "new_tag": _NEW, "scenario": scenario},
        cwd=tmp_path,
        capture_output=True,
        timeout=15,
    )
    calls = (tmp_path / "calls").read_text().splitlines()
    unsupported = {"no_wait", "no_timeout", "help_error"}
    not_switched = {"active", "late", "backup", "compose"} | unsupported
    if scenario in unsupported:
        assert calls == ["compose up --help"]
        assert not (tmp_path / "previous-image.txt").exists()
        assert not (tmp_path / "database-before.sql.gz").exists()
    assert (tmp_path / "switched").exists() == (scenario not in not_switched)
    assert not any(line.startswith("tag ") or "prune" in line for line in calls)
    removed = [line for line in calls if line.startswith("image rm ")]
    assert removed == ([f"image rm {_OLD}"] if scenario == "ok" else [])
    if scenario in not_switched | {"wrong", "unhealthy", "restarted", "smoke", "incomplete"}:
        assert result.returncode != 0
    else:
        assert result.returncode == 0, result.stderr
        assert (tmp_path / "previous-image.txt").exists()
        assert (tmp_path / "database-before.sql.gz").stat().st_size > 0
        assert any("python -B -" in line for line in calls)
        if scenario != "stopped":
            kept_dbs = sorted(tmp_path.glob("no-task-quota-old-*/database-before.sql.gz"))
            assert len(kept_dbs) == 2
            for idx in range(3):
                old_dir = tmp_path / f"no-task-quota-old-{idx}"
                assert (old_dir / "image.yml").is_file()
                assert not (old_dir / "source.tar.gz").exists()
                assert not (old_dir / "deep_research").exists()
