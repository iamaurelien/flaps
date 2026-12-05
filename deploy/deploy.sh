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

HEALTH_URL="$(health_url)"

IMAGE="$(docker compose config --images | head -n 1)"
[[ -n "$IMAGE" ]] || die "cannot resolve the image name from docker-compose.yml"
PREVIOUS="${IMAGE%:*}:previous"
LASTGOOD="${IMAGE%:*}:last-good"
PREBUILD="${IMAGE%:*}:pre-build"
PREBUILD_PINNED=0

image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || true; }

cleanup_prebuild() {
  if ((PREBUILD_PINNED)); then
    docker image rm "$PREBUILD" >/dev/null 2>&1 || true
    PREBUILD_PINNED=0
    trap - INT TERM
  fi
}

# True when a container is running and answers /healthz. The image to keep as :previous is then the last one
# that deployed healthy (tag :last-good), never the tag on disk, which points to the broken build after a
# failed deploy. (Container image ids are not reliable with the containerd image store, so they are not used.)
running_healthy() {
  [[ -n "$(docker compose ps --status running -q flaps 2>/dev/null | head -n 1)" ]] &&
    curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1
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

  local old_ref="" old_id="" new_id=""
  if running_healthy; then
    old_id="$(image_id "$LASTGOOD")"
    if [[ -n "$old_id" ]]; then
      old_ref="$LASTGOOD"
    else
      old_id="$(image_id "$IMAGE")"
      if [[ -n "$old_id" ]]; then
        old_ref="$IMAGE"
      fi
    fi
    if [[ -n "$old_ref" ]]; then
      # Pin the active image before build: with the containerd image store, overwriting
      # the sole tag on an image dereferences its id immediately, making a post-build tag fail.
      docker tag "$old_ref" "$PREBUILD"
      PREBUILD_PINNED=1
      trap cleanup_prebuild EXIT
      trap 'exit 130' INT
      trap 'exit 143' TERM
    fi
  else
    log "no healthy running container: $PREVIOUS is left as it is"
  fi
  log "building $IMAGE"
  docker compose build || die "build failed, the running container is untouched"
  new_id="$(image_id "$IMAGE")"
  if [[ -n "$old_id" && "$old_id" != "$new_id" ]]; then
    docker tag "$PREBUILD" "$PREVIOUS"
    log "previous image kept as $PREVIOUS"
  fi
  cleanup_prebuild

  docker compose up -d
  if ! wait_healthy; then
    log "deploy FAILED after ${SECONDS}s; run 'deploy/deploy.sh rollback' to return to $PREVIOUS"
    return 1
  fi
  docker tag "$IMAGE" "$LASTGOOD"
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
  docker tag "$IMAGE" "$LASTGOOD"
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
