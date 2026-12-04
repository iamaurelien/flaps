#!/usr/bin/env bash
# Shared helpers for deploy.sh and backup.sh. Sourced, not executed.

log() { printf '[flaps] %s\n' "$*"; }
die() {
  printf '[flaps] ERROR: %s\n' "$*" >&2
  exit 1
}

# Read KEY from .env without sourcing it (values may contain shell metacharacters).
env_value() {
  local key="$1" file="${2:-.env}"
  [[ -f "$file" ]] || return 0
  sed -n "s/^${key}=//p" "$file" | tail -n 1 | tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# Host data directory, same default as docker-compose.yml (FLAPS_DATA_DIR).
data_dir() {
  local d="${FLAPS_DATA_DIR:-$(env_value FLAPS_DATA_DIR)}"
  printf '%s' "${d:-./data}"
}

# The published port is fixed to 8791 in docker-compose.yml; only HEALTH_URL overrides it.
health_url() { printf '%s' "${HEALTH_URL:-http://127.0.0.1:8791/healthz}"; }

# Poll /healthz until it answers or HEALTH_TIMEOUT seconds (wall clock) have passed.
wait_healthy() {
  local timeout="${HEALTH_TIMEOUT:-60}" url deadline
  [[ "$timeout" =~ ^[1-9][0-9]*$ ]] || die "HEALTH_TIMEOUT must be a positive integer"
  url="$(health_url)"
  deadline=$((SECONDS + timeout))
  while ((SECONDS < deadline)); do
    if curl -fsS --max-time 3 "$url" >/dev/null 2>&1; then
      log "healthy ($url)"
      return 0
    fi
    sleep 1
  done
  log "no healthy answer from $url within ${timeout}s; last container logs:"
  docker compose logs --tail 30 flaps >&2 || true
  return 1
}

# Host-side SQLite tooling: sqlite3, or Node.js >= 24 (node:sqlite).
host_sqlite_tool() {
  if command -v sqlite3 >/dev/null 2>&1; then
    echo sqlite3
  elif command -v node >/dev/null 2>&1 && [[ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]]; then
    echo node
  else
    die "need sqlite3 or Node.js 24+ on the host (sudo apt-get install sqlite3)"
  fi
}

# Consistent online copy of a SQLite database (backup API, never a raw cp of a WAL database).
# The copy is switched to journal_mode=DELETE: one self-contained file, no -wal/-shm.
sqlite_backup() {
  local src="$1" dest="$2" tool
  tool="$(host_sqlite_tool)" || return 1
  rm -f "$dest"
  if [[ "$tool" == sqlite3 ]]; then
    # The destination sits inside single quotes of a sqlite3 dot-command.
    [[ "$dest" != *"'"* ]] || die "backup path must not contain a single quote"
    sqlite3 "$src" ".timeout 5000" ".backup '$dest'"
    sqlite3 "$dest" "PRAGMA journal_mode=DELETE;" >/dev/null
  else
    node -e "
      const { DatabaseSync, backup } = require('node:sqlite');
      (async () => {
        const db = new DatabaseSync(process.argv[1], { readOnly: true, timeout: 5000 });
        await backup(db, process.argv[2]);
        db.close();
        const copy = new DatabaseSync(process.argv[2]);
        copy.exec('PRAGMA journal_mode=DELETE');
        copy.close();
      })().catch((e) => { console.error(e.message); process.exit(1); });
    " "$src" "$dest"
  fi
}

# Prints "ok" when the database passes PRAGMA integrity_check, anything else on failure.
sqlite_check() {
  local f="$1" tool
  tool="$(host_sqlite_tool)" || return 1
  if [[ "$tool" == sqlite3 ]]; then
    sqlite3 "$f" "PRAGMA integrity_check;"
  else
    node -e "
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1], { readOnly: true });
      console.log(db.prepare('PRAGMA integrity_check').get().integrity_check);
      db.close();
    " "$f"
  fi
}
