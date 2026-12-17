"""Prepare or activate an authorized Aliyun source snapshot.

Activation checks Compose wait support, backs up the database and replaces the API.
After readiness and the synthetic smoke test, remove only the previous unused
snapshot tag. Verify the shell offline with tests/test_deploy_snapshot_aliyun.py.
"""

from __future__ import annotations

import argparse
import json
import re
import shlex
import subprocess
from pathlib import Path


def ssh(alias: str, script: str) -> None:
    subprocess.run(
        [
            "ssh",
            "-T",
            "-o",
            "BatchMode=yes",
            "-o",
            "StrictHostKeyChecking=yes",
            "-o",
            "ConnectTimeout=15",
            alias,
            "bash",
            "-s",
        ],
        input=script.encode(),
        check=True,
        timeout=600,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--authorized-ssh", required=True)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--staging", required=True)
    parser.add_argument("--phase", choices=("prepare", "build", "activate"), required=True)
    args = parser.parse_args()
    if args.authorized_ssh != "Aliyun":
        raise ValueError("This release procedure is scoped to the Aliyun SSH alias")
    if not re.fullmatch(
        r"/www/wwwroot/deep-research-agent-deploy/no-task-quota-[A-Za-z0-9-]+",
        args.staging,
    ):
        raise ValueError("Staging path is outside the authorized project release directory")
    snapshot = args.snapshot.resolve()
    archive = json.loads((snapshot / "archive.json").read_text(encoding="utf-8"))
    identity = archive["snapshot_id"]
    if not re.fullmatch(r"[a-f0-9]{64}", identity):
        raise ValueError("Invalid snapshot identity")
    staging = shlex.quote(args.staging)
    image = f"deep-research-agent:snapshot-{identity[:12]}"
    if args.phase == "prepare":
        ssh(args.authorized_ssh, f"set -euo pipefail\numask 077\nmkdir {staging}\n")
        subprocess.run(
            [
                "scp",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                str(snapshot / "source.tar.gz"),
                f"{args.authorized_ssh}:{args.staging}/source.tar.gz",
            ],
            check=True,
            timeout=300,
        )
    if args.phase in {"prepare", "build"}:
        ssh(
            args.authorized_ssh,
            f"""set -euo pipefail
umask 077
cd {staging}
printf '%s  source.tar.gz\\n' '{archive["archive_sha256"]}' | sha256sum -c -
python3 - <<'PY'
import hashlib,json,pathlib,tarfile
root=pathlib.Path.cwd()
with tarfile.open('source.tar.gz') as package:
    for member in package.getmembers():
        target=(root/member.name).resolve()
        if (target != root and root not in target.parents) or not member.isfile():
            raise RuntimeError('Unsafe archive member')
    package.extractall(root)
manifest=json.loads((root/'release-manifest.json').read_text())
for name,expected in manifest['source_sha256'].items():
    if hashlib.sha256((root/name).read_bytes()).hexdigest()!=expected:
        raise RuntimeError('Source hash mismatch: '+name)
print('Verified source snapshot:',manifest['snapshot_id'])
PY
DOCKER_BUILDKIT=0 docker build --memory=128m --cpu-quota=50000 --network=none \\
    -f Dockerfile.snapshot -t {image} . < /dev/null
docker image inspect {image} --format '{{{{.Id}}}}'
printf 'services:\\n  api:\\n    image: {image}\\n' > image.yml
docker inspect deep-research-agent-api-1 \\
    --format '{{{{index .Config.Labels "com.docker.compose.project.config_files"}}}}' \\
    > previous-compose.txt
""",
        )
        return
    smoke = Path(__file__).with_name("smoke_container.py").read_text(encoding="utf-8")
    ssh(
        args.authorized_ssh,
        f"""set -euo pipefail
umask 077
cd {staging}
up_help=$(docker compose up --help < /dev/null)
for option in --wait --wait-timeout; do
    if ! grep -Eq "^[[:space:]]*$option([[:space:]]|$)" <<< "$up_help"; then
        printf 'Docker Compose up does not advertise %s. Activation stopped.\\n' "$option" >&2
        exit 14
    fi
done
previous=$(cat previous-compose.txt)
IFS=',' read -r -a previous_files <<< "$previous"
compose_files=()
for file in "${{previous_files[@]}}"; do
    case "$file" in
        /www/wwwroot/deep-research-agent/docker-compose.yml) ;;
        /www/wwwroot/deep-research-agent-deploy/*) ;;
        *) printf 'Unexpected Compose path\\n'; exit 13 ;;
    esac
    test -f "$file"
    compose_files+=(-f "$file")
done
actual=$(docker image inspect {image} \\
    --format '{{{{index .Config.Labels "org.science-research.snapshot"}}}}')
test "$actual" = '{identity}'
api=deep-research-agent-api-1
expected=$(docker image inspect {image} --format '{{{{.Id}}}}')
[[ "$expected" =~ ^sha256:[0-9a-f]{{64}}$ ]]
active=$(docker exec deep-research-agent-db-1 psql -U dr -d deep_research -At -c \\
    "select (select count(*) from research_run \\
        where status not in ('done','needs_review','error','cancelled')) \\
        + (select count(*) from qa_message \\
        where status not in ('done','fallback','cancelled','error'));" < /dev/null)
test "$active" = 0 || {{ printf 'Active work detected: %s\\n' "$active"; exit 12; }}
old_id=$(docker inspect "$api" --format '{{{{.Image}}}}')
old_tag=$(docker inspect "$api" --format '{{{{.Config.Image}}}}')
printf '%s\\n' "$old_id" > previous-image.txt
docker exec deep-research-agent-db-1 pg_dump -U dr deep_research < /dev/null \\
    | gzip -1 > database-before.sql.gz
gzip -t database-before.sql.gz
active=$(docker exec deep-research-agent-db-1 psql -U dr -d deep_research -At -c \\
    "select (select count(*) from research_run \\
        where status not in ('done','needs_review','error','cancelled')) \\
        + (select count(*) from qa_message \\
        where status not in ('done','fallback','cancelled','error'));" < /dev/null)
test "$active" = 0 || {{ printf 'Active work appeared: %s\\n' "$active"; exit 12; }}
docker compose -p deep-research-agent "${{compose_files[@]}}" -f image.yml up \\
    -d --no-deps --force-recreate --wait --wait-timeout 120 api < /dev/null
check_live() {{
    test "$(docker inspect "$api" --format '{{{{.Image}}}}')" = "$expected"
    test "$(docker inspect "$api" --format '{{{{.Config.Image}}}}')" = '{image}'
    status=$(docker inspect "$api" --format '{{{{.State.Health.Status}}}} {{{{.RestartCount}}}}')
    test "$status" = 'healthy 0'
    test "$(docker image inspect {image} --format '{{{{.Id}}}}')" = "$expected"
}}
check_live
docker exec -i "$api" python -B - <<'PY_SMOKE'
{smoke}
PY_SMOKE
printf '%s\\n' "$expected"
if [[ "$old_tag" =~ ^deep-research-agent:snapshot-[0-9a-f]{{12}}$ &&
      "$old_id" =~ ^sha256:[0-9a-f]{{64}}$ &&
      "$old_id" != "$expected" && "$old_tag" != '{image}' ]]; then
    containers=$(docker ps -aq --no-trunc)
    test -n "$containers"
    mapfile -t ids <<< "$containers"
    used=$(docker inspect --type container --format '{{{{.Image}}}}' "${{ids[@]}}")
    mapfile -t images <<< "$used"
    test "${{#images[@]}}" = "${{#ids[@]}}"
    for id in "${{images[@]}}"; do
        [[ "$id" =~ ^sha256:[0-9a-f]{{64}}$ ]]
        if [[ "$id" == "$old_id" ]]; then
            echo 'Previous snapshot still referenced by a container; keeping it.'
            exit 0
        fi
    done
    if [[ $(docker image inspect "$old_tag" --format '{{{{.Id}}}}') == "$old_id" ]]; then
        check_live
        docker image rm "$old_tag"
    else
        echo 'Previous snapshot tag changed or absent; skipped removal.'
    fi
fi
check_live
deploy_root=$(dirname {staging})
if [[ "$deploy_root" == /www/wwwroot/deep-research-agent-deploy || "$deploy_root" == . ]]; then
    shopt -s nullglob
    mapfile -t backups < <(
        ls -1t "$deploy_root"/no-task-quota-*/database-before.sql.gz 2>/dev/null || true
    )
    if (( ${{#backups[@]}} > 2 )); then
        rm -f -- "${{backups[@]:2}}"
    fi
    for old_dir in "$deploy_root"/no-task-quota-*; do
        [[ -d "$old_dir" && ! -L "$old_dir" ]] || continue
        rm -rf -- "$old_dir"/source.tar.gz \\
            "$old_dir"/deep_research "$old_dir"/frontend "$old_dir"/tests \\
            "$old_dir"/alembic "$old_dir"/scripts "$old_dir"/framework \\
            "$old_dir"/docs "$old_dir"/eval "$old_dir"/models
    done
fi
""",
    )


if __name__ == "__main__":
    main()
