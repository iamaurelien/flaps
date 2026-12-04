#!/usr/bin/env bash
# Flaps deploy, rollback and status (Docker Compose v2).
#
#   deploy/deploy.sh [deploy] [--no-pull] [--no-backup]   update from main, build, restart, wait for /healthz
#   deploy/deploy.sh rollback                             run the previous image again (<flaps>:previous)
#   deploy/deploy.sh status                               image ids, container state, /healthz
#
# Safe to re-run: an unchanged build keeps the existing rollback image. Any failure exits non-zero.
# Environment: HEALTH_TIMEOUT (seconds, default 60), HEALTH_URL (default http://127.0.0.1:$PORT/healthz).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/lib.sh
. "$ROOT/deploy/lib.sh"
cd "$ROOT"

command -v docker >/dev/null 2>&1 || die "docker not found"
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 plugin not found"
command -v curl >/dev/null 2>&1 || die "curl not found"

PORT="${PORT:-$(env_value PORT)}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:${PORT:-8791}/healthz}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"
[[ "$HEALTH_TIMEOUT" =~ ^[1-9][0-9]*$ ]] || die "HEALTH_TIMEOUT must be a positive integer"

IMAGE="$(docker compose config --images | head -n 1)"
[[ -n "$IMAGE" ]] || die "cannot resolve the image name from docker-compose.yml"
PREVIOUS="${IMAGE%:*}:previous"

image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || true; }

wait_healthy() {
  local waited=0
  while ((waited < HEALTH_TIMEOUT)); do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then
      log "healthy after ${waited}s ($HEALTH_URL)"
      return 0
    fi
    sleep 1
    waited=$((waited + 1))
  done
  log "no healthy answer from $HEALTH_URL within ${HEALTH_TIMEOUT}s; last container logs:"
  docker compose logs --tail 30 flaps >&2 || true
  return 1
}

cmd_deploy() {
  local pull=1 backup=1 arg
  for arg in "$@"; do
    case "$arg" in
      --no-pull) pull=0 ;;
      --no-backup) backup=0 ;;
      *) die "unknown option: $arg" ;;
    esac
  done
  SECONDS=0

  if ((pull)); then
    local branch
    branch="$(git rev-parse --abbrev-ref HEAD)"
    [[ "$branch" == "main" ]] || die "on branch '$branch', not main (use --no-pull to deploy the current checkout)"
    git pull --ff-only origin main || die "git pull --ff-only failed (local changes or diverged history)"
  fi
  log "revision: $(git rev-parse --short HEAD)"

  if ((backup)) && [[ -f "$(data_dir)/flaps.db" ]]; then
    "$ROOT/deploy/backup.sh" backup || die "pre-deploy backup failed, aborting (use --no-backup to skip)"
  fi

  local old_id new_id
  old_id="$(image_id "$IMAGE")"
  log "building $IMAGE"
  docker compose build || die "build failed, the running container is untouched"
  new_id="$(image_id "$IMAGE")"
  if [[ -n "$old_id" && "$old_id" != "$new_id" ]]; then
    docker tag "$old_id" "$PREVIOUS"
    log "previous image kept as $PREVIOUS"
  fi

  docker compose up -d
  if ! wait_healthy; then
    log "deploy FAILED after ${SECONDS}s; run 'deploy/deploy.sh rollback' to return to $PREVIOUS"
    return 1
  fi
  log "deploy OK in ${SECONDS}s"
}

cmd_rollback() {
  SECONDS=0
  [[ -n "$(image_id "$PREVIOUS")" ]] || die "no $PREVIOUS image: nothing to roll back to"
  docker tag "$PREVIOUS" "$IMAGE"
  docker compose up -d --no-build --force-recreate
  if ! wait_healthy; then
    log "rollback FAILED after ${SECONDS}s"
    return 1
  fi
  log "rollback OK in ${SECONDS}s (database untouched; restore a backup with deploy/backup.sh restore if the schema changed)"
}

cmd_status() {
  log "current : $(image_id "$IMAGE" || true)"
  log "previous: $(image_id "$PREVIOUS" || true)"
  docker compose ps
  curl -fsS --max-time 3 "$HEALTH_URL" && echo
}

case "${1:-deploy}" in
  deploy) shift || true; cmd_deploy "$@" ;;
  rollback) cmd_rollback ;;
  status) cmd_status ;;
  --*) cmd_deploy "$@" ;;
  *) die "usage: deploy.sh [deploy [--no-pull] [--no-backup] | rollback | status]" ;;
esac
