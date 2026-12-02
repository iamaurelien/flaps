import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
  'OFL-1.1',
  'CC-BY-4.0',
  'ODC-By-1.0',
  'ODbL-1.0',
]);

const SHARP_LGPL_RE = /^LGPL-(?:2\.1|3\.0)(?:-(?:only|or-later))?$/i;

export interface LicenseViolation {
  pkg: string;
  license: string;
  reason: string;
}

interface LockPackage {
  name?: string;
  license?: string;
  dev?: boolean;
}

function stripOuterParens(expr: string): string {
  let s = expr.trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let wrapsWhole = true;
    for (let i = 0; i < s.length - 1; i += 1) {
      if (s[i] === '(') depth += 1;
      else if (s[i] === ')') depth -= 1;
      if (depth === 0) {
        wrapsWhole = false;
        break;
      }
    }
    if (!wrapsWhole) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

function splitTopLevel(expr: string, op: 'OR' | 'AND'): string[] {
  const parts: string[] = [];
  const token = ` ${op} `;
  let depth = 0;
  let start = 0;
  for (let i = 0; i < expr.length; i += 1) {
    if (expr[i] === '(') depth += 1;
    else if (expr[i] === ')') depth -= 1;
    else if (depth === 0 && expr.slice(i, i + token.length).toUpperCase() === token) {
      parts.push(expr.slice(start, i).trim());
      start = i + token.length;
      i += token.length - 1;
    }
  }
  parts.push(expr.slice(start).trim());
  return parts;
}

function isSharpLibvips(pkgName: string): boolean {
  return pkgName.startsWith('@img/sharp-libvips-');
}

function isLightningCss(pkgName: string): boolean {
  return pkgName === 'lightningcss' || pkgName.startsWith('lightningcss-');
}

export function isLicenseAllowed(expr: string | undefined, pkgName: string, isDev: boolean): boolean {
  if (!expr?.trim()) return false;
  const clean = stripOuterParens(expr);
  if (!clean) return false;

  const orParts = splitTopLevel(clean, 'OR');
  if (orParts.length > 1) return orParts.some((p) => isLicenseAllowed(p, pkgName, isDev));

  const andParts = splitTopLevel(clean, 'AND');
  if (andParts.length > 1) return andParts.every((p) => isLicenseAllowed(p, pkgName, isDev));

  if (ALLOWED_LICENSES.has(clean)) return true;
  if (isDev && isSharpLibvips(pkgName) && SHARP_LGPL_RE.test(clean)) return true;
  if (isDev && isLightningCss(pkgName) && clean === 'MPL-2.0') return true;
  return false;
}

function packageNameFromPath(pkgPath: string, entry: LockPackage): string {
  if (entry.name) return entry.name;
  const idx = pkgPath.lastIndexOf('node_modules/');
  return idx === -1 ? pkgPath : pkgPath.slice(idx + 'node_modules/'.length);
}

export function checkLockfile(
  lockfilePath: string,
  rootDir?: string,
): { checked: number; violations: LicenseViolation[] } {
  const resolved = resolve(lockfilePath);
  const baseDir = rootDir ?? dirname(resolved);
  const data = JSON.parse(readFileSync(resolved, 'utf8')) as { packages?: Record<string, LockPackage> };
  const packages = data.packages ?? {};
  const violations: LicenseViolation[] = [];
  let checked = 0;

  for (const [pkgPath, entry] of Object.entries(packages)) {
    if (pkgPath === '') continue;
    checked += 1;
    const pkgName = packageNameFromPath(pkgPath, entry);
    let license = entry.license;
    if (!license) {
      const pkgJsonPath = join(baseDir, pkgPath, 'package.json');
      if (existsSync(pkgJsonPath)) {
        const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { license?: string };
        license = pkgJson.license;
      }
    }
    if (!isLicenseAllowed(license, pkgName, Boolean(entry.dev))) {
      violations.push({
        pkg: pkgName,
        license: license ?? 'UNKNOWN',
        reason: license ? 'disallowed license' : 'missing/unknown license',
      });
    }
  }

  return { checked, violations };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const target = process.argv[2] ?? 'package-lock.json';
  const result = checkLockfile(target);
  if (result.violations.length > 0) {
    process.stderr.write(
      `License check failed (${result.violations.length} violation(s) in ${result.checked} packages):\n`,
    );
    for (const v of result.violations) {
      process.stderr.write(`  - ${v.pkg}: ${v.license} (${v.reason})\n`);
    }
    process.exit(1);
  }
  process.stdout.write(`License check passed: ${result.checked} packages verified.\n`);
}
