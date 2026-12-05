import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TOKENS_CSS = readFileSync(resolve('src/web/styles/tokens.css'), 'utf8');
const BASE_CSS = readFileSync(resolve('src/web/styles/base.css'), 'utf8');
const COMPONENTS_CSS = readFileSync(resolve('src/web/styles/components.css'), 'utf8');

function extractBlock(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  if (idx === -1) throw new Error(`Missing CSS block "${selector}"`);
  const open = css.indexOf('{', idx + selector.length);
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`Unclosed CSS block "${selector}"`);
}

function readHex(block: string, token: string): string {
  const m = block.match(new RegExp(`${token}\\s*:\\s*(#[0-9a-f]{6});`, 'i'));
  if (!m?.[1]) throw new Error(`Missing hex token ${token}`);
  return m[1].toLowerCase();
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 0xff) + 0.7152 * lin((n >> 8) & 0xff) + 0.0722 * lin(n & 0xff);
}

function contrast(a: string, b: string): number {
  const [la, lb] = [luminance(a), luminance(b)];
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('a11y CSS invariants (contrast, focus, reduced motion, iOS touch/font)', () => {
  const darkBlock = extractBlock(TOKENS_CSS, ':root {');
  const mediaLight = extractBlock(
    extractBlock(TOKENS_CSS, '@media (prefers-color-scheme: light)'),
    ':root:not([data-theme="dark"])',
  );
  const explicitLight = extractBlock(TOKENS_CSS, ':root[data-theme="light"]');

  it('meets WCAG AA (>= 4.5:1) for all text, status and accent pairs in dark and light themes', () => {
    const bgs = ['--bg', '--surface', '--elevated'] as const;
    const fgs = [
      '--text-primary',
      '--text-secondary',
      '--text-muted',
      '--accent',
      '--status-ontime',
      '--status-delayed',
      '--status-cancelled',
    ] as const;

    for (const [name, block] of [
      ['dark', darkBlock],
      ['light (@media)', mediaLight],
      ['light ([data-theme])', explicitLight],
    ] as const) {
      for (const bg of bgs) {
        for (const fg of fgs) {
          const ratio = contrast(readHex(block, fg), readHex(block, bg));
          expect(ratio, `${name}: ${fg} on ${bg} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrast(readHex(block, '--accent-ink'), readHex(block, '--accent'))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(readHex(block, '--flap-fg'), readHex(block, '--flap-bg'))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('defines visible focus rings, reduced-motion overrides, and iOS >= 16px input font size', () => {
    expect(BASE_CSS).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    expect(BASE_CSS).toMatch(/\.skip-link\s*\{[^}]*min-height:\s*44px/);
    expect(COMPONENTS_CSS).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(COMPONENTS_CSS).not.toMatch(/transition:\s*all\b/);
    // Inputs and textareas must stay >= 16px (--text-base) to prevent Safari iOS auto-zoom on focus.
    expect(COMPONENTS_CSS).toMatch(/\.field-input\s*\{[^}]*font-size:\s*var\(--text-base\)/);
    expect(COMPONENTS_CSS).toMatch(/\.bcbp-input\s*\{[^}]*font-size:\s*var\(--text-base\)/);
  });

  it('gates targeted backdrop-filter strictly to TabBar and BottomSheet with opaque fallbacks (ADR 0011)', () => {
    expect(COMPONENTS_CSS).toMatch(/@supports\s*\(backdrop-filter:\s*blur\(1px\)\)/);
    expect(COMPONENTS_CSS).toMatch(/@media\s*\(prefers-reduced-transparency:\s*reduce\)/);
    // Strip comments and check every declaration block that sets backdrop-filter.
    const cleanCss = COMPONENTS_CSS.replace(/\/\*[\s\S]*?\*\//g, '');
    const backdropSelectors = [...cleanCss.matchAll(/([^{};@]+)\{[^{}]*backdrop-filter\s*:/g)].map((m) =>
      (m[1] ?? '').replace(/\s+/g, ' ').trim(),
    );
    expect(backdropSelectors.length).toBeGreaterThanOrEqual(2);
    for (const selector of backdropSelectors) {
      expect(selector).toBe('.tabbar, .bottom-sheet');
    }
  });
});
