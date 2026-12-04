#!/usr/bin/env bash
# Flaps backup and restore of the SQLite database.
#
#   deploy/backup.sh [backup]        consistent snapshot into BACKUP_DIR, then rotation
#   deploy/backup.sh list            list snapshots
#   deploy/backup.sh restore FILE    restore FILE (stops the container, keeps the old DB aside)
#
# Environment: FLAPS_DATA_DIR (default ./data), BACKUP_DIR (default ./backups),
# BACKUP_KEEP (snapshots kept, default 14), FLAPS_NO_DOCKER=1 (never touch Docker).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/lib.sh
. "$ROOT/deploy/lib.sh"
cd "$ROOT"

DATA="$(data_dir)"
DB="$DATA/flaps.db"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP="${BACKUP_KEEP:-14}"
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a positive integer"

cmd_backup() {
  [[ -f "$DB" ]] || die "no database at $DB"
  mkdir -p "$BACKUP_DIR"
  local out
  out="$BACKUP_DIR/flaps-$(date -u +%Y%m%dT%H%M%SZ).db"
  sqlite_backup "$DB" "$out.tmp"
  [[ "$(sqlite_check "$out.tmp")" == "ok" ]] || {
    rm -f "$out.tmp"
    die "integrity check failed on the new snapshot, nothing kept"
  }
  mv "$out.tmp" "$out"
  chmod 600 "$out"
  log "backup written: $out ($(wc -c <"$out" | tr -d ' ') bytes)"
  # Rotation: keep the KEEP newest snapshots (names sort chronologically).
  local old
  while IFS= read -r old; do
    rm -f -- "$old"
    log "rotated out: $old"
  done < <(find "$BACKUP_DIR" -maxdepth 1 -name 'flaps-*.db' | sort -r | tail -n +"$((KEEP + 1))")
}

cmd_list() {
  find "$BACKUP_DIR" -maxdepth 1 -name 'flaps-*.db' 2>/dev/null | sort
}

compose_running() {
  [[ "${FLAPS_NO_DOCKER:-0}" != "1" ]] && command -v docker >/dev/null 2>&1 &&
    [[ -n "$(docker compose ps --status running -q flaps 2>/dev/null)" ]]
}

cmd_restore() {
  local src="${1:-}"
  [[ -n "$src" ]] || die "usage: backup.sh restore FILE"
  [[ -f "$src" ]] || die "no such file: $src"
  [[ "$(sqlite_check "$src")" == "ok" ]] || die "$src fails the integrity check, refusing to restore"

  local was_running=0
  if compose_running; then
    was_running=1
    log "stopping the container"
    docker compose stop flaps >/dev/null
  fi

  mkdir -p "$DATA"
  local aside=""
  if [[ -f "$DB" ]]; then
    aside="$DB.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$DB" "$aside"
    log "previous database kept as $aside"
  fi
  rm -f "$DB-wal" "$DB-shm"
  cp "$src" "$DB"
  # The container runs as uid 1000: give the restored file the owner and mode of the one it replaces.
  if [[ -n "$aside" ]]; then
    chown --reference="$aside" "$DB" 2>/dev/null || true
    chmod --reference="$aside" "$DB" 2>/dev/null || true
  else
    chown 1000:1000 "$DB" 2>/dev/null || true
    chmod 660 "$DB"
  fi
  log "restored $src -> $DB"

  if [[ "$was_running" == "1" ]]; then
    docker compose start flaps >/dev/null
    log "container started"
  fi
}

case "${1:-backup}" in
  backup) cmd_backup ;;
  list) cmd_list ;;
  restore) cmd_restore "${2:-}" ;;
  *) die "usage: backup.sh [backup|list|restore FILE]" ;;
esac
