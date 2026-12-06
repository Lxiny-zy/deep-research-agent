"""Prepare or activate an authorized Aliyun source snapshot, retaining rollback inputs."""

from __future__ import annotations

import argparse
import json
import re
import shlex
import subprocess
from pathlib import Path


def ssh(alias: str, script: str) -> None:
    subprocess.run(
        ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
         "-o", "ConnectTimeout=15", alias, "bash", "-s"],
        input=script.encode(), check=True, timeout=600,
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
        r"/www/wwwroot/deep-research-agent-deploy/no-task-quota-[A-Za-z0-9-]+", args.staging,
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
        subprocess.run([
            "scp", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            str(snapshot / "source.tar.gz"), f"{args.authorized_ssh}:{args.staging}/source.tar.gz",
        ], check=True, timeout=300)
    if args.phase in {"prepare", "build"}:
        ssh(args.authorized_ssh, f"""set -euo pipefail
umask 077
cd {staging}
printf '%s  source.tar.gz\\n' '{archive['archive_sha256']}' | sha256sum -c -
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
""")
        return
    ssh(args.authorized_ssh, f"""set -euo pipefail
umask 077
cd {staging}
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
active=$(docker exec deep-research-agent-db-1 psql -U dr -d deep_research -At -c \\
    "select (select count(*) from research_run \\
        where status not in ('done','needs_review','error','cancelled')) \\
        + (select count(*) from qa_message \\
        where status not in ('done','fallback','cancelled','error'));" < /dev/null)
test "$active" = 0 || {{ printf 'Active work detected: %s\\n' "$active"; exit 12; }}
docker inspect deep-research-agent-api-1 --format '{{{{.Image}}}}' > previous-image.txt
docker tag "$(cat previous-image.txt)" deep-research-agent:rollback-{identity[:12]}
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
    -d --no-deps --force-recreate api < /dev/null
docker inspect deep-research-agent-api-1 --format '{{{{.Image}}}}'
""")


if __name__ == "__main__":
    main()
