import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PrivacyFinding {
  path: string;
  line: number;
  rule: string;
  match: string;
}

export interface PrivacyReport {
  scanned: number;
  findings: PrivacyFinding[];
}

/** Lines carrying this marker are skipped: RFC ranges in config, pattern definitions, test fixtures. */
const ALLOW_MARKER = 'privacy-ok';

/**
 * IPv4 blocks that cannot identify a personal network: unspecified, RFC 1918, loopback,
 * link-local and the RFC 5737 documentation blocks. The RFC 6598 shared address space is
 * deliberately absent: it is what VPN tailnets use.
 */
const ALLOWED_V4_CIDRS: readonly string[] = [
  '0.0.0.0/32',
  '10.0.0.0/8',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.51.100.0/24',
  '203.0.113.0/24',
];

const ALLOWED_EMAIL_DOMAIN = 'users.noreply.github.com';
const ALLOWED_EMAIL_DOMAIN_PATTERN = /^example\.[a-z0-9-]+$/i;
const DOCKERFILE_PATH = 'Dockerfile';
/** Only the official Node image user is tolerated, and only inside the Dockerfile. */
const CONTAINER_USER = 'node';

interface Rule {
  id: string;
  regex: RegExp;
  /** Returns true when the match is acceptable after all. */
  allowed?: (match: RegExpMatchArray, path: string) => boolean;
}

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (part.length === 0 || part.length > 3 || !/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = value * 256 + octet;
  }
  return value;
}

const ALLOWED_V4_RANGES = ALLOWED_V4_CIDRS.map((cidr) => {
  const [base, bits] = cidr.split('/');
  const value = base === undefined ? null : ipv4ToNumber(base);
  const prefix = Number(bits);
  if (value === null || bits === undefined || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    throw new Error(`Invalid IPv4 CIDR in the privacy allowlist: ${cidr}`);
  }
  const size = 2 ** (32 - prefix);
  const start = Math.floor(value / size) * size;
  return { start, end: start + size - 1 };
});

function isAllowedIpv4(match: RegExpMatchArray): boolean {
  const value = ipv4ToNumber(match[1] ?? '');
  if (value === null) return true;
  return ALLOWED_V4_RANGES.some((range) => value >= range.start && value <= range.end);
}

function isAllowedEmail(match: RegExpMatchArray): boolean {
  const domain = (match[1] ?? '').toLowerCase();
  return domain === ALLOWED_EMAIL_DOMAIN || ALLOWED_EMAIL_DOMAIN_PATTERN.test(domain);
}

const RULES: readonly Rule[] = [
  {
    id: 'public-ipv4',
    regex: /(?<![\d.])((?:\d{1,3}\.){3}\d{1,3})(?!\.?\d)/g,
    allowed: isAllowedIpv4,
  },
  { id: 'tailnet-host', regex: /\b[a-z0-9-]+\.ts\.net(?![\w.-])/gi },
  { id: 'dynamic-dns-host', regex: /\b(?:[a-z0-9-]+\.)*duckdns\.org(?![\w.-])/gi },
  {
    id: 'home-path',
    regex: /(?<![\w-])\/home\/([A-Za-z0-9._-]+)/g,
    allowed: (match, path) => path === DOCKERFILE_PATH && match[1] === CONTAINER_USER,
  },
  { id: 'workspace-path', regex: /(?<![\w-])\/workspace(?![\w-])/g }, // privacy-ok
  {
    id: 'email',
    regex: /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g,
    allowed: isAllowedEmail,
  },
  { id: 'private-key', regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g },
  { id: 'github-token', regex: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/g },
  { id: 'github-fine-grained-token', regex: /\bgithub_pat_[A-Za-z0-9_]{36,}\b/g },
  { id: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'slack-token', regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { id: 'stripe-key', regex: /\b[sr]k_live_[A-Za-z0-9]{16,}\b/g },
  { id: 'google-api-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: 'api-key', regex: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/g },
];

export function scanText(text: string, path = ''): PrivacyFinding[] {
  const findings: PrivacyFinding[] = [];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (line.includes(ALLOW_MARKER)) continue;
    for (const rule of RULES) {
      for (const match of line.matchAll(rule.regex)) {
        if (rule.allowed?.(match, path)) continue;
        findings.push({ path, line: index + 1, rule: rule.id, match: match[0] });
      }
    }
  }
  return findings;
}

export function listTrackedFiles(rootDir: string): string[] {
  const output = execFileSync('git', ['ls-files', '-z'], { cwd: rootDir, encoding: 'utf8' });
  return output.split('\0').filter((file) => file !== '');
}

/** Same heuristic as git: a NUL byte in the first 8 KB means binary. */
function isTextFile(content: Buffer): boolean {
  return !content.subarray(0, 8000).includes(0);
}

export function checkPrivacy(rootDir = process.cwd()): PrivacyReport {
  const files = listTrackedFiles(rootDir);
  const findings: PrivacyFinding[] = [];
  let scanned = 0;
  for (const file of files) {
    const content = readFileSync(resolve(rootDir, file));
    if (!isTextFile(content)) continue;
    scanned += 1;
    findings.push(...scanText(content.toString('utf8'), file));
  }
  return { scanned, findings };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const { scanned, findings } = checkPrivacy();
  if (findings.length > 0) {
    process.stderr.write(`Privacy check failed (${findings.length} finding(s) in ${scanned} files):\n`);
    for (const finding of findings) {
      process.stderr.write(`  - ${finding.path}:${finding.line} [${finding.rule}] ${finding.match}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(`Privacy check passed: ${scanned} files verified.\n`);
}
