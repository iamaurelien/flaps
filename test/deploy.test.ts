import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  stub(
    'docker',
    `
echo "$*" >> "$STUB_STATE/calls.log"
f() { echo "$STUB_STATE/img.$(echo "$1" | tr '/:' '__')"; }
case "$1 $2" in
  "compose version") exit 0 ;;
  "compose config") echo flaps:test ;;
  "compose build") echo "\${STUB_BUILD_ID:-sha256:new}" > "$(f flaps:test)"; [ "\${STUB_BUILD_FAIL:-0}" = 1 ] && exit 1; exit 0 ;;
  "compose up") cp "$(f flaps:test)" "$STUB_STATE/running"; exit 0 ;;
  "compose ps") [ -n "\${STUB_RUNNING:-}" ] && echo cid; exit 0 ;;
  "image inspect") N="\${@: -1}"; [ -f "$(f "$N")" ] && cat "$(f "$N")" || exit 1 ;;
  "image tag") exit 0 ;;
esac
if [ "$1" = tag ]; then
  if [ -f "$(f "$2")" ]; then cp "$(f "$2")" "$(f "$3")"; else echo "$2" > "$(f "$3")"; fi
fi
exit 0`,
  );
  stub('curl', '[ "${STUB_HEALTHY:-1}" = 1 ]');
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
  const calls = () => readFileSync(join(state, 'calls.log'), 'utf8');
  const imgState = (n: string) => readFileSync(join(state, `img.${n}`), 'utf8').trim();

  it('builds, restarts, waits for health and keeps the old image as :previous', () => {
    writeFileSync(join(state, 'img.flaps_test'), 'sha256:old\n');
    const r = run(DEPLOY, [], { STUB_BUILD_ID: 'sha256:new' });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/deploy OK in \d+s/);
    expect(calls()).toContain('git pull --ff-only origin main');
    expect(calls()).toContain('compose up -d');
    expect(imgState('flaps_previous')).toBe('sha256:old');
    expect(imgState('flaps_test')).toBe('sha256:new');
  });

  it('is idempotent: re-running an unchanged build keeps the real rollback image', () => {
    writeFileSync(join(state, 'img.flaps_test'), 'sha256:old\n');
    run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:new' });
    const r = run(DEPLOY, ['--no-pull'], { STUB_BUILD_ID: 'sha256:new' });
    expect(r.code).toBe(0);
    expect(imgState('flaps_previous')).toBe('sha256:old');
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

  it('fails without touching the container when the build fails', () => {
    const r = run(DEPLOY, ['--no-pull'], { STUB_BUILD_FAIL: '1' });
    expect(r.code).not.toBe(0);
    expect(calls()).not.toContain('compose up');
  });

  it('refuses to pull from a branch other than main', () => {
    const r = run(DEPLOY, [], { STUB_BRANCH: 'feature' });
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('not main');
  });

  it('rolls back to :previous, prints the elapsed time, and fails without a previous image', () => {
    expect(run(DEPLOY, ['rollback']).code).not.toBe(0);
    writeFileSync(join(state, 'img.flaps_test'), 'sha256:old\n');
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
    const r = spawnSync('shellcheck', ['-x', 'deploy/lib.sh', 'deploy/backup.sh', 'deploy/deploy.sh'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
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
