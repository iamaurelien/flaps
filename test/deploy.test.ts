import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '..');
const BACKUP = join(ROOT, 'deploy/backup.sh');
const DEPLOY = join(ROOT, 'deploy/deploy.sh');

let tmp: string;
let data: string;
let backups: string;
let stubBin: string;
let state: string;

function run(script: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync('bash', [script, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      PATH: `${stubBin}:${process.env.PATH}`,
      HOME: tmp,
      FLAPS_DATA_DIR: data,
      BACKUP_DIR: backups,
      FLAPS_NO_DOCKER: '1',
      STUB_STATE: state,
      ...env,
    },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function makeDb(rows: string[]) {
  mkdirSync(data, { recursive: true });
  const db = new DatabaseSync(join(data, 'flaps.db'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS t (v TEXT)');
  for (const v of rows) db.prepare('INSERT INTO t VALUES (?)').run(v);
  return db; // left open on purpose: rows still sit in the WAL
}

function values(file: string): string[] {
  const db = new DatabaseSync(file, { readOnly: true });
  const out = (db.prepare('SELECT v FROM t ORDER BY rowid').all() as { v: string }[]).map((r) => r.v);
  db.close();
  return out;
}

function stub(name: string, body: string) {
  const f = join(stubBin, name);
  writeFileSync(f, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(f, 0o755);
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'flaps-deploy-'));
  data = join(tmp, 'data');
  backups = join(tmp, 'backups');
  stubBin = join(tmp, 'bin');
  state = join(tmp, 'state');
  mkdirSync(stubBin);
  mkdirSync(state);

  // Fake docker: images are files under $STUB_STATE, every call is appended to calls.log.
  // Mirrors the containerd image store: tagging an image id fails if no tag still points to it.
  stub(
    'docker',
    `
echo "$*" >> "$STUB_STATE/calls.log"
f() { echo "$STUB_STATE/img.$(echo "$1" | tr '/:' '__')"; }
case "$1 $2" in
  "compose version") exit 0 ;;
  "compose config") echo flaps:test ;;
  "compose build") [ "\${STUB_BUILD_FAIL:-0}" = 1 ] && exit 1; echo "\${STUB_BUILD_ID:-sha256:new}" > "$(f flaps:test)"; exit 0 ;;
  "compose up") cp "$(f flaps:test)" "$STUB_STATE/running"; exit 0 ;;
  "compose ps") { [ -n "\${STUB_RUNNING:-}" ] || [ -f "$STUB_STATE/running" ]; } && echo cid; exit 0 ;;
  "image inspect") N="\${@: -1}"; [ -f "$(f "$N")" ] && cat "$(f "$N")" || exit 1 ;;
  "image rm") rm -f "$(f "$3")"; exit 0 ;;
  "image tag") exit 0 ;;
esac
if [ "$1" = tag ]; then
  if [ -f "$(f "$2")" ]; then
    cp "$(f "$2")" "$(f "$3")"
  elif grep -Fqx "$2" "$STUB_STATE"/img.* 2>/dev/null; then
    echo "$2" > "$(f "$3")"
  else
    echo "Error response from daemon: No such image: $2" >&2
    exit 1
  fi
fi
exit 0`,
  );
  // Healthy unless forced down, or unless the running image is the one named "sha256:bad".
  stub('curl', '[ "${STUB_HEALTHY:-1}" = 1 ] && [ "$(cat "$STUB_STATE/running" 2>/dev/null)" != sha256:bad ]');
  stub(
    'git',
    `case "$1 $2" in
  "rev-parse --abbrev-ref") echo "\${STUB_BRANCH:-main}" ;;
  "rev-parse --short") echo abc1234 ;;
  *) echo "git $*" >> "$STUB_STATE/calls.log" ;;
esac`,
  );
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('backup.sh', () => {
  it('snapshots a live WAL database including rows not yet checkpointed', () => {
    const db = makeDb(['a', 'b']);
    expect(existsSync(join(data, 'flaps.db-wal'))).toBe(true);
    const r = run(BACKUP, ['backup']);
    db.close();
    expect(r.code).toBe(0);
    const files = readdirSync(backups).filter((f) => /^flaps-\d{8}T\d{6}Z\.db$/.test(f));
    expect(files).toHaveLength(1);
    expect(values(join(backups, files[0] as string))).toEqual(['a', 'b']);
  });

  it('writes private files only: backups/ is 700, snapshots 600, no temporary leftovers', () => {
    makeDb(['a']).close();
    expect(run(BACKUP, ['backup']).code).toBe(0);
    expect(statSync(backups).mode & 0o777).toBe(0o700);
    const names = readdirSync(backups);
    expect(names).toHaveLength(1);
    expect(statSync(join(backups, names[0] as string)).mode & 0o777).toBe(0o600);
  });

  it('removes its temporary file when the snapshot fails', () => {
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'flaps.db'), 'not a database'.repeat(100));
    expect(run(BACKUP, ['backup']).code).not.toBe(0);
    expect(readdirSync(backups)).toEqual([]);
  });

  it('fails when there is no database', () => {
    const r = run(BACKUP, ['backup']);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('no database');
  });

  it('keeps only BACKUP_KEEP newest snapshots', () => {
    makeDb(['a']).close();
    mkdirSync(backups, { recursive: true });
    for (const d of ['20250101T000000Z', '20250102T000000Z', '20250103T000000Z']) {
      writeFileSync(join(backups, `flaps-${d}.db`), 'x');
    }
    const r = run(BACKUP, ['backup'], { BACKUP_KEEP: '2' });
    expect(r.code).toBe(0);
    const left = readdirSync(backups).sort();
    expect(left).toHaveLength(2);
    expect(left).toContain('flaps-20250103T000000Z.db');
    expect(left).not.toContain('flaps-20250101T000000Z.db');
  });

  it('restores a snapshot, keeps the replaced database aside and drops stale WAL files', () => {
    const db = makeDb(['before']);
    run(BACKUP, ['backup']);
    db.prepare('INSERT INTO t VALUES (?)').run('after');
    db.close();
    const snap = run(BACKUP, ['list']).out.trim().split('\n')[0] as string;

    const r = run(BACKUP, ['restore', snap]);
    expect(r.code).toBe(0);
    expect(values(join(data, 'flaps.db'))).toEqual(['before']);
    const aside = readdirSync(data).filter((f) => f.includes('.before-restore-'));
    expect(aside).toHaveLength(1);
    expect(values(join(data, aside[0] as string))).toEqual(['before', 'after']);
  });

  it('refuses a corrupt or missing snapshot and leaves the database alone', () => {
    makeDb(['keep']).close();
    const bad = join(tmp, 'bad.db');
    writeFileSync(bad, 'not a database'.repeat(100));
    expect(run(BACKUP, ['restore', bad]).code).not.toBe(0);
    expect(run(BACKUP, ['restore', join(tmp, 'nope.db')]).code).not.toBe(0);
    expect(values(join(data, 'flaps.db'))).toEqual(['keep']);
  });

  it('resolves a relative snapshot path against the caller directory, not the clone', () => {
    makeDb(['x']).close();
    run(BACKUP, ['backup']);
    const snap = run(BACKUP, ['list']).out.trim();
    const other = join(tmp, 'other');
    mkdirSync(other);
    writeFileSync(join(other, 'my-snap.db'), readFileSync(snap));
    const r = spawnSync('bash', [BACKUP, 'restore', './my-snap.db'], {
      cwd: other,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, FLAPS_DATA_DIR: data, BACKUP_DIR: backups, FLAPS_NO_DOCKER: '1' },
    });
    expect(r.status).toBe(0);
    expect(values(join(data, 'flaps.db'))).toEqual(['x']);
  });

  it('fails when /healthz does not answer after the restart', () => {
    makeDb(['x']).close();
    run(BACKUP, ['backup']);
    const snap = run(BACKUP, ['list']).out.trim();
    const r = run(BACKUP, ['restore', snap], {
      FLAPS_NO_DOCKER: '0',
      STUB_RUNNING: '1',
      STUB_HEALTHY: '0',
      HEALTH_TIMEOUT: '2',
    });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('/healthz');
  });

  it.skipIf(process.getuid?.() === 0)('starts the container again when the restore fails before the swap', () => {
    makeDb(['keep']).close();
    run(BACKUP, ['backup']);
    const snap = run(BACKUP, ['list']).out.trim();
    chmodSync(data, 0o555); // no write access: staging the new file fails
    try {
      const r = run(BACKUP, ['restore', snap], { FLAPS_NO_DOCKER: '0', STUB_RUNNING: '1' });
      expect(r.code).not.toBe(0);
      const calls = readFileSync(join(state, 'calls.log'), 'utf8');
      expect(calls.indexOf('compose start flaps')).toBeGreaterThan(calls.indexOf('compose stop flaps'));
    } finally {
      chmodSync(data, 0o755);
    }
    expect(values(join(data, 'flaps.db'))).toEqual(['keep']);
  });

  it('stops and restarts the container around a restore when it is running', () => {
    makeDb(['x']).close();
    run(BACKUP, ['backup']);
    const snap = run(BACKUP, ['list']).out.trim();
    const r = run(BACKUP, ['restore', snap], { FLAPS_NO_DOCKER: '0', STUB_RUNNING: '1' });
    expect(r.code).toBe(0);
    const calls = readFileSync(join(state, 'calls.log'), 'utf8');
    expect(calls.indexOf('compose stop flaps')).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf('compose start flaps')).toBeGreaterThan(calls.indexOf('compose stop flaps'));
  });
});

describe('deploy.sh', () => {
  const seed = (id: string) => {
    writeFileSync(join(state, 'img.flaps_test'), `${id}\n`);
    writeFileSync(join(state, 'running'), `${id}\n`);
  };
  const calls = () => readFileSync(join(state, 'calls.log'), 'utf8');
  const imgState = (n: string) => readFileSync(join(state, `img.${n}`), 'utf8').trim();

  it('builds, restarts, waits for health and keeps the old image as :previous', () => {
    seed('sha256:old');
    const r = run(DEPLOY, [], { STUB_BUILD_ID: 'sha256:new' });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/deploy OK in \d+s/);
    const log = calls();
    expect(log).toContain('git pull --ff-only origin main');
    expect(log).toContain('compose up -d');
    expect(log.indexOf('tag flaps:test flaps:pre-build')).toBeLessThan(log.indexOf('compose build'));
    expect(imgState('flaps_previous')).toBe('sha256:old');
    expect(imgState('flaps_last-good')).toBe('sha256:new');
    expect(imgState('flaps_test')).toBe('sha256:new');
    expect(existsSync(join(state, 'img.flaps_pre-build'))).toBe(false);
  });

  it('never overwrites :previous with the image of a failed deploy', () => {
    seed('sha256:v1');
    const failed = run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:bad', HEALTH_TIMEOUT: '2' });
    expect(failed.code).not.toBe(0);
    expect(imgState('flaps_previous')).toBe('sha256:v1');
    // Operator ships a fix without rolling back: v2 (bad) is the tag on disk and the running container.
    const fixed = run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:v3', HEALTH_TIMEOUT: '2' });
    expect(fixed.code).toBe(0);
    expect(fixed.out).toContain('no healthy running container');
    expect(imgState('flaps_previous')).toBe('sha256:v1');
  });

  it('is idempotent: re-running an unchanged build keeps the real rollback image and removes :pre-build', () => {
    seed('sha256:old');
    run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:new' });
    const r = run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:new' });
    expect(r.code).toBe(0);
    expect(imgState('flaps_previous')).toBe('sha256:old');
    expect(existsSync(join(state, 'img.flaps_pre-build'))).toBe(false);
  });

  it('backs up an existing database first and aborts if that fails', () => {
    makeDb(['a']).close();
    expect(run(DEPLOY, ['--no-pull']).code).toBe(0);
    expect(readdirSync(backups)).toHaveLength(1);
    writeFileSync(join(data, 'flaps.db'), 'corrupt'.repeat(500));
    const r = run(DEPLOY, ['--no-pull']);
    expect(r.code).not.toBe(0);
    expect(
      calls()
        .split('\n')
        .filter((l) => l === 'compose build'),
    ).toHaveLength(1);
  });

  it('exits non-zero and points to rollback when /healthz never answers', () => {
    const r = run(DEPLOY, ['--no-pull'], { STUB_HEALTHY: '0', HEALTH_TIMEOUT: '2' });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('deploy FAILED');
    expect(r.out).toContain('rollback');
  });

  it('fails without touching the container and cleans up :pre-build when the build fails', () => {
    seed('sha256:v1');
    writeFileSync(join(state, 'img.flaps_previous'), 'sha256:v0\n');
    writeFileSync(join(state, 'img.flaps_last-good'), 'sha256:v1\n');
    const r = run(DEPLOY, ['--no-pull'], { STUB_BUILD_FAIL: '1' });
    expect(r.code).not.toBe(0);
    const log = calls();
    expect(log).toContain('tag flaps:last-good flaps:pre-build');
    expect(log).toContain('image rm flaps:pre-build');
    expect(log).not.toContain('compose up');
    expect(existsSync(join(state, 'img.flaps_pre-build'))).toBe(false);
    expect(imgState('flaps_previous')).toBe('sha256:v0');
    expect(imgState('flaps_last-good')).toBe('sha256:v1');
  });

  it('promotes :last-good to :previous via :pre-build even when the tag on disk differs', () => {
    seed('sha256:stale');
    writeFileSync(join(state, 'img.flaps_last-good'), 'sha256:v1\n');
    const r = run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:v2' });
    expect(r.code).toBe(0);
    const log = calls();
    expect(log.indexOf('tag flaps:last-good flaps:pre-build')).toBeLessThan(log.indexOf('compose build'));
    expect(imgState('flaps_previous')).toBe('sha256:v1');
    expect(imgState('flaps_last-good')).toBe('sha256:v2');
    expect(existsSync(join(state, 'img.flaps_pre-build'))).toBe(false);
  });

  it('refuses to pull from a branch other than main', () => {
    const r = run(DEPLOY, [], { STUB_BRANCH: 'feature' });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('not main');
  });

  it('rolls back to :previous, prints the elapsed time, and fails without a previous image', () => {
    expect(run(DEPLOY, ['rollback']).code).not.toBe(0);
    seed('sha256:old');
    run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:new' });
    const r = run(DEPLOY, ['rollback']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/rollback OK in \d+s/);
    expect(calls()).toContain('compose up -d --no-build --force-recreate');
    expect(imgState('flaps_test')).toBe('sha256:old');
    expect(readFileSync(join(state, 'running'), 'utf8').trim()).toBe('sha256:old');
  });
});

describe('shell quality', () => {
  const hasShellcheck = spawnSync('shellcheck', ['--version']).status === 0;
  it.skipIf(!hasShellcheck)('shellcheck is clean', () => {
    const r = spawnSync(
      'shellcheck',
      ['-x', 'deploy/lib.sh', 'deploy/backup.sh', 'deploy/deploy.sh', 'test/deploy-docker.sh'],
      {
        cwd: ROOT,
        encoding: 'utf8',
      },
    );
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
  });

  it('scripts are executable and parse', () => {
    for (const f of ['deploy/backup.sh', 'deploy/deploy.sh']) {
      expect(spawnSync('test', ['-x', join(ROOT, f)]).status).toBe(0);
    }
    for (const f of ['lib', 'backup', 'deploy']) {
      expect(spawnSync('bash', ['-n', join(ROOT, `deploy/${f}.sh`)]).status).toBe(0);
    }
  });
});
