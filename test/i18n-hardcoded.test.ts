import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const USER_FACING_ATTRS = /\b(aria-label|placeholder|title|alt|download)\s*=\s*(?:"([^"]+)"|'([^']+)')/g;
const DIRECT_LOCALE_IMPORT = /from\s+['"][^'"]*shared\/i18n\/(?:fr|es)\.ts['"]/;
const WEB_UI_FILES = [
  resolve('src/web/App.tsx'),
  ...['src/web/screens', 'src/web/components', 'src/web/globe'].flatMap((dir) =>
    readdirSync(resolve(dir))
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => resolve(dir, f)),
  ),
];

interface HardcodedFinding {
  file: string;
  line: number;
  kind: 'jsx-text' | 'jsx-attr' | 'direct-locale-import';
  text: string;
}

/** Strips block/line comments while keeping line numbers intact. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, p1: string) => p1 + ' '.repeat(m.length - p1.length));
}

function lineAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) if (source[i] === '\n') line++;
  return line;
}

/**
 * Scans TSX source for hardcoded user-facing strings or direct single-locale imports:
 * 1. Direct imports of `shared/i18n/fr.ts` or `es.ts` (must go through `locale.ts` / `useLocale()`).
 * 2. Hardcoded string literals in user-facing JSX attributes (`aria-label`, `placeholder`, `title`, `alt`, `download`).
 * 3. Hardcoded literal JSX text nodes containing words (two+ letters) between JSX tags.
 */
function scanTsxForHardcodedStrings(rawSource: string, filePath: string): HardcodedFinding[] {
  const source = stripComments(rawSource);
  const findings: HardcodedFinding[] = [];

  const importMatch = DIRECT_LOCALE_IMPORT.exec(source);
  if (importMatch) {
    findings.push({
      file: filePath,
      line: lineAt(source, importMatch.index),
      kind: 'direct-locale-import',
      text: importMatch[0],
    });
  }

  for (const match of source.matchAll(USER_FACING_ATTRS)) {
    const attr = match[1] ?? '';
    const value = (match[2] ?? match[3] ?? '').trim();
    if (/\p{L}{2,}/u.test(value)) {
      findings.push({
        file: filePath,
        line: lineAt(source, match.index ?? 0),
        kind: 'jsx-attr',
        text: `${attr}="${value}"`,
      });
    }
  }

  // Match literal JSX text:
  // (a) pure element text `<tag ...>text</tag>`
  // (b) mixed text adjacent to `{expr}` before a closing tag `}<text></tag>` (e.g. `{speed} kt`)
  const jsxTextRes = [
    /<[A-Za-z][A-Za-z0-9]*(?:\s[^<>]*?)?>([^<>{}]+)<\/[A-Za-z][A-Za-z0-9]*>/g,
    /\}([^<>{}\n]+)<\/[A-Za-z][A-Za-z0-9]*>/g,
  ];
  for (const re of jsxTextRes) {
    for (const match of source.matchAll(re)) {
      const text = (match[1] ?? '').trim();
      if (/\p{L}{2,}/u.test(text)) {
        findings.push({
          file: filePath,
          line: lineAt(source, match.index ?? 0),
          kind: 'jsx-text',
          text,
        });
      }
    }
  }

  return findings;
}

describe('no hardcoded UI strings in screens or components', () => {
  it('finds zero hardcoded text, user-facing attributes, or direct fr/es imports across src/web', () => {
    const all: HardcodedFinding[] = [];
    for (const file of WEB_UI_FILES) {
      const rel = relative(process.cwd(), file);
      all.push(...scanTsxForHardcodedStrings(readFileSync(file, 'utf8'), rel));
    }
    expect(
      all,
      `Hardcoded UI strings found:\n${all.map((f) => `  ${f.file}:${f.line} [${f.kind}] ${f.text}`).join('\n')}`,
    ).toEqual([]);
  });

  it('catches hardcoded JSX text, mixed text, attributes, and direct locale imports when introduced', () => {
    const sample = `
      import { fr } from '../../shared/i18n/fr.ts';
      export function Demo({ n }: { n: number }) {
        return (
          <div>
            <button aria-label="Fermer la fenêtre">Enregistrer</button>
            <span>{n} vols</span>
          </div>
        );
      }
    `;
    const found = scanTsxForHardcodedStrings(sample, join('src/web/screens', 'Demo.tsx'));
    expect(found.map((f) => f.kind)).toEqual(['direct-locale-import', 'jsx-attr', 'jsx-text', 'jsx-text']);
  });
});
