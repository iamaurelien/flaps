import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const mock = process.argv.includes('--mock');
const children: ChildProcess[] = [];

function run(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}): void {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } });
  const fmt = (chunk: Buffer) =>
    chunk
      .toString()
      .split('\n')
      .filter(Boolean)
      .map((l) => `[${name}] ${l}\n`)
      .join('');
  child.stdout?.on('data', (c: Buffer) => process.stdout.write(fmt(c)));
  child.stderr?.on('data', (c: Buffer) => process.stderr.write(fmt(c)));
  child.on('exit', (code) => shutdown(code ?? 1));
  children.push(child);
}

let stopping = false;
function shutdown(code: number): void {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill('SIGTERM');
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

run('api', process.execPath, ['--watch', 'src/server/main.ts'], {
  ORIGIN: process.env.ORIGIN ?? 'http://localhost:5173',
  RP_ID: process.env.RP_ID ?? 'localhost',
  SERVE_STATIC: 'false',
  ...(mock ? { FLAPS_PROVIDER: 'fake', FLAPS_SEED_FAKE: '1' } : {}),
});
run('web', process.execPath, ['node_modules/vite/bin/vite.js']);
