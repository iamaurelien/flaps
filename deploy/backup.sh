#!/usr/bin/env bash
# Flaps backup and restore of the SQLite database.
#
#   deploy/backup.sh [backup]        consistent snapshot into BACKUP_DIR, then rotation
#   deploy/backup.sh list            list snapshots
#   deploy/backup.sh restore FILE    restore FILE (stops the container, keeps the old DB aside)
#
# With the container running, the snapshot is taken inside it (`docker compose exec`, uid 1000, Node 24):
# no sqlite3 and no permission on data/ needed on the host. Otherwise it uses sqlite3 or Node 24 on the host.
# Restore needs write access to data/ as the owner of the database (uid 1000): use sudo from another user.
#
# Environment: FLAPS_DATA_DIR (default ./data), BACKUP_DIR (default ./backups), BACKUP_KEEP (default 14),
# HEALTH_URL/HEALTH_TIMEOUT, FLAPS_NO_DOCKER=1 (never touch Docker). Relative paths in the environment are
# relative to the clone directory; the FILE argument of restore is relative to where you run the command.
set -euo pipefail
umask 077

CALLER_PWD="$PWD"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=deploy/lib.sh
. "$ROOT/deploy/lib.sh"
cd "$ROOT"

DATA="$(data_dir)"
DB="$DATA/flaps.db"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
KEEP="${BACKUP_KEEP:-14}"
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a positive integer"

# Container state. "running" is enough to exec into; restore also treats "restarting" (crash loop) as active.
container_running() {
  [[ "${FLAPS_NO_DOCKER:-0}" != "1" ]] && command -v docker >/dev/null 2>&1 &&
    [[ -n "$(docker compose ps --status running -q flaps 2>/dev/null)" ]]
}
container_active() {
  container_running ||
    {
      [[ "${FLAPS_NO_DOCKER:-0}" != "1" ]] && command -v docker >/dev/null 2>&1 &&
        [[ -n "$(docker compose ps --status restarting -q flaps 2>/dev/null)" ]]
    }
}

TMP=""
cleanup_tmp() {
  [[ -z "$TMP" ]] || rm -f -- "$TMP" "$TMP-wal" "$TMP-shm" "$TMP-journal"
}

# Snapshot taken inside the running container, streamed to $1.
docker_snapshot() {
  local dest="$1" inner=/app/data/.backup-snapshot.db
  docker compose exec -T flaps node -e "
    const { DatabaseSync, backup } = require('node:sqlite');
    const fs = require('node:fs');
    (async () => {
      fs.rmSync('$inner', { force: true });
      const db = new DatabaseSync('/app/data/flaps.db', { readOnly: true, timeout: 5000 });
      await backup(db, '$inner');
      db.close();
      const copy = new DatabaseSync('$inner');
      copy.exec('PRAGMA journal_mode=DELETE');
      const res = copy.prepare('PRAGMA integrity_check').get().integrity_check;
      copy.close();
      if (res !== 'ok') { console.error('integrity_check: ' + res); process.exit(1); }
    })().catch((e) => { console.error(e.message); process.exit(1); });
  " || {
    docker compose exec -T flaps rm -f /app/data/.backup-snapshot.db || true
    return 1
  }
  docker compose exec -T flaps cat "$inner" >"$dest" || {
    docker compose exec -T flaps rm -f "$inner" || true
    return 1
  }
  docker compose exec -T flaps rm -f "$inner"
}

cmd_backup() {
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  local out stamp
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  out="$BACKUP_DIR/flaps-$stamp.db"
  [[ ! -e "$out" ]] || die "$out already exists (two backups in the same second)"
  TMP="$(mktemp "$BACKUP_DIR/.flaps-backup.XXXXXX")" # mode 600 (umask 077), removed by the EXIT trap on failure
  trap cleanup_tmp EXIT

  if container_running; then
    log "taking the snapshot inside the running container"
    # The integrity check runs in the container too: the host may have neither sqlite3 nor Node.
    docker_snapshot "$TMP" || die "snapshot or its integrity check failed inside the container, nothing kept"
  else
    [[ -f "$DB" ]] || die "no database at $DB"
    sqlite_backup "$DB" "$TMP"
    [[ "$(sqlite_check "$TMP")" == "ok" ]] || die "integrity check failed on the new snapshot, nothing kept"
  fi
  mv "$TMP" "$out"
  TMP=""
  log "backup written: $out ($(wc -c <"$out" | tr -d ' ') bytes)"
  # Rotation: keep the KEEP newest snapshots (names sort chronologically).
  local old
  while IFS= read -r old; do
    rm -f -- "$old"
    log "rotated out: $old"
  done < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'flaps-[0-9]*T[0-9]*Z.db' | sort -r | tail -n +"$((KEEP + 1))")
}

cmd_list() {
  find "$BACKUP_DIR" -maxdepth 1 -type f -name 'flaps-[0-9]*T[0-9]*Z.db' 2>/dev/null | sort
}

WAS_RUNNING=0
restart_on_exit() {
  if ((WAS_RUNNING)); then
    WAS_RUNNING=0
    log "restoring failed: starting the container again with the database it had"
    docker compose start flaps >/dev/null || log "WARNING: could not start the container, run 'docker compose start flaps'"
  fi
}

cmd_restore() {
  local src="${1:-}"
  [[ -n "$src" ]] || die "usage: backup.sh restore FILE"
  [[ "$src" == /* ]] || src="$CALLER_PWD/$src"
  [[ -f "$src" ]] || die "no such file: $src"
  [[ "$(sqlite_check "$src")" == "ok" ]] || die "$src fails the integrity check, refusing to restore"

  mkdir -p "$DATA"
  # Owner of the file to create: the one of the database it replaces, else the container user.
  local owner="1000:1000" stage="$DB.restore-tmp"
  [[ ! -f "$DB" ]] || owner="$(stat -c '%u:%g' "$DB")"

  if container_active; then
    WAS_RUNNING=1
    trap restart_on_exit EXIT
    log "stopping the container"
    docker compose stop flaps >/dev/null
  fi

  # Stage the new file next to the database; every failure here leaves the current database in place.
  rm -f -- "$stage"
  cp -- "$src" "$stage" || die "cannot write in $DATA (run with sudo, or as the owner of the database)"
  chown "$owner" "$stage" 2>/dev/null || true
  [[ "$(stat -c '%u:%g' "$stage")" == "$owner" ]] || {
    rm -f -- "$stage"
    die "cannot give the restored database to uid:gid $owner (run this command with sudo)"
  }
  chmod 660 "$stage"

  if [[ -f "$DB" ]]; then
    local aside
    aside="$DB.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
    mv -- "$DB" "$aside"
    [[ ! -f "$DB-wal" ]] || mv -- "$DB-wal" "$aside-wal"
    [[ ! -f "$DB-shm" ]] || mv -- "$DB-shm" "$aside-shm"
    log "previous database kept as $aside"
  fi
  mv -- "$stage" "$DB"
  log "restored $src -> $DB"

  if ((WAS_RUNNING)); then
    docker compose start flaps >/dev/null
    WAS_RUNNING=0
    log "container started"
    wait_healthy || die "the container does not answer /healthz after the restore"
  fi
}

case "${1:-backup}" in
  backup) cmd_backup ;;
  list) cmd_list ;;
  restore) cmd_restore "${2:-}" ;;
  *) die "usage: backup.sh [backup|list|restore FILE]" ;;
esac
