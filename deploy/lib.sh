#!/usr/bin/env bash
# Shared helpers for deploy.sh, rollback and backup.sh. Sourced, not executed.

log() { printf '[flaps] %s\n' "$*"; }
die() {
  printf '[flaps] ERROR: %s\n' "$*" >&2
  exit 1
}

# Resolve the repository root from the sourcing script (deploy/ lives one level below).
repo_root() { cd "$(dirname "${BASH_SOURCE[1]}")/.." && pwd; }

# Read KEY from .env without sourcing it (values may contain shell metacharacters).
env_value() {
  local key="$1" file="${2:-.env}"
  [[ -f "$file" ]] || return 0
  sed -n "s/^${key}=//p" "$file" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# Host data directory, same default as docker-compose.yml (FLAPS_DATA_DIR).
data_dir() {
  local d="${FLAPS_DATA_DIR:-$(env_value FLAPS_DATA_DIR)}"
  printf '%s' "${d:-./data}"
}

# Consistent online copy of a SQLite database (backup API, never a raw cp of a WAL database).
# Prefers the sqlite3 CLI, falls back to Node 24's built-in node:sqlite.
sqlite_backup() {
  local src="$1" dest="$2"
  rm -f "$dest"
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$src" ".timeout 5000" ".backup '$dest'"
    sqlite3 "$dest" "PRAGMA journal_mode=DELETE;" >/dev/null
  elif command -v node >/dev/null 2>&1; then
    node -e "
      const { DatabaseSync, backup } = require('node:sqlite');
      (async () => {
        const db = new DatabaseSync(process.argv[1], { readOnly: true });
        await backup(db, process.argv[2]);
        db.close();
        // The copy keeps WAL mode; switch it off so the snapshot is one self-contained file.
        const copy = new DatabaseSync(process.argv[2]);
        copy.exec('PRAGMA journal_mode=DELETE');
        copy.close();
      })().catch((e) => { console.error(e.message); process.exit(1); });
    " "$src" "$dest"
  else
    die "need sqlite3 or Node.js 24+ on the host to take a consistent backup"
  fi
}

# Prints "ok" when the database passes PRAGMA integrity_check, anything else on failure.
sqlite_check() {
  local f="$1"
  if command -v sqlite3 >/dev/null 2>&1; then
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
