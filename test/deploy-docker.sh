#!/usr/bin/env bash
# Real-Docker exercise of deploy.sh and backup.sh on a throwaway stack (CI "docker" job, or locally with
# Docker access). Uses a temporary data and backup directory and a temporary .env; refuses to run if .env exists.
# Measures the rollback time on a real engine and fails above ROLLBACK_BUDGET seconds (default 120).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
[[ ! -e .env ]] || {
  echo "refusing to run: .env exists" >&2
  exit 1
}

WORK="$(mktemp -d)"
export FLAPS_DATA_DIR="$WORK/data" BACKUP_DIR="$WORK/backups" HEALTH_TIMEOUT=90
MARKER="scripts/.deploy-test-marker"
mkdir -m 777 "$FLAPS_DATA_DIR"
cat >.env <<ENV
ORIGIN=http://localhost
RP_ID=localhost
COOKIE_SECURE=false
FLAPS_DATA_DIR=$FLAPS_DATA_DIR
ENV
cleanup() {
  docker compose down --timeout 5 >/dev/null 2>&1 || true
  rm -f .env "$MARKER"
  sudo -n rm -rf "$WORK" 2>/dev/null || rm -rf "$WORK"
}
trap cleanup EXIT

IMAGE="$(docker compose config --images | head -n 1)"
id_of() { docker image inspect --format '{{.Id}}' "$1"; }

echo "== deploy v1"
deploy/deploy.sh --no-pull --no-backup
V1="$(id_of "$IMAGE")"

echo "== deploy v2 (new build context, so a new image)"
date >"$MARKER"
deploy/deploy.sh --no-pull
V2="$(id_of "$IMAGE")"
[[ "$V1" != "$V2" ]] || {
  echo "v2 image equals v1" >&2
  exit 1
}
[[ "$(id_of "${IMAGE%:*}:previous")" == "$V1" ]] || {
  echo ":previous is not v1" >&2
  exit 1
}

echo "== backup from the running container"
deploy/backup.sh
SNAP="$(deploy/backup.sh list | tail -n 1)"
[[ "$(stat -c %a "$SNAP")" == "600" ]] || {
  echo "snapshot is not mode 600" >&2
  exit 1
}

echo "== restore (the database belongs to uid 1000: use sudo when we are another user)"
if [[ "$(id -u)" == "1000" ]]; then
  deploy/backup.sh restore "$SNAP"
else
  sudo -n --preserve-env=FLAPS_DATA_DIR,BACKUP_DIR,HEALTH_TIMEOUT deploy/backup.sh restore "$SNAP"
fi
curl -fsS http://127.0.0.1:8791/healthz >/dev/null

echo "== rollback"
START="$(date +%s)"
deploy/deploy.sh rollback
ELAPSED=$(($(date +%s) - START))
echo "rollback_seconds=$ELAPSED"
[[ "$(id_of "$IMAGE")" == "$V1" ]] || {
  echo "rollback did not restore v1" >&2
  exit 1
}
((ELAPSED < ${ROLLBACK_BUDGET:-120})) || {
  echo "rollback took ${ELAPSED}s" >&2
  exit 1
}
echo "OK"
