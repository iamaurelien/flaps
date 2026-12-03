import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const TOKENS_PATH = resolve('src/web/styles/tokens.css');
const REQUIRED_TOKENS = ['--bg', '--globe-land', '--globe-ocean', '--globe-ice', '--globe-boundary'] as const;

type RequiredToken = (typeof REQUIRED_TOKENS)[number];
type TokenMap = Record<RequiredToken, string>;

function extractBlock(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  if (idx === -1) {
    throw new Error(`Missing CSS block "${selector}" in src/web/styles/tokens.css`);
  }
  const openBrace = css.indexOf('{', idx + selector.length);
  if (openBrace === -1) {
    throw new Error(`Malformed CSS block "${selector}" (missing opening brace)`);
  }
  let depth = 0;
  for (let i = openBrace; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) {
        return css.slice(openBrace + 1, i);
      }
    }
  }
  throw new Error(`Malformed CSS block "${selector}" (unclosed brace)`);
}

function parseTokens(blockBody: string, label: string): TokenMap {
  const result = {} as Partial<TokenMap>;
  for (const token of REQUIRED_TOKENS) {
    const match = blockBody.match(new RegExp(`${token}\\s*:\\s*([^;]+);`));
    if (!match?.[1]) {
      throw new Error(`Missing required token "${token}" in ${label} block of src/web/styles/tokens.css`);
    }
    const value = match[1].trim();
    if (!/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) {
      throw new Error(`Token "${token}" in ${label} must be a hex color, got "${value}"`);
    }
    result[token] = value.toLowerCase();
  }
  return result as TokenMap;
}

function relativeLuminance(hex: string): number {
  const raw = hex.slice(1);
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((c) => c + c)
          .join('')
      : raw;
  const n = Number.parseInt(full, 16);
  const linearize = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const r = linearize((n >> 16) & 0xff);
  const g = linearize((n >> 8) & 0xff);
  const b = linearize(n & 0xff);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function wcagContrast(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('globe palette WCAG contrast', () => {
  const css = readFileSync(TOKENS_PATH, 'utf8');
  const darkBlock = extractBlock(css, ':root {');
  const mediaLightOuter = extractBlock(css, '@media (prefers-color-scheme: light)');
  const mediaLightBlock = extractBlock(mediaLightOuter, ':root:not([data-theme="dark"])');
  const explicitLightBlock = extractBlock(css, ':root[data-theme="light"]');

  const dark = parseTokens(darkBlock, 'dark (:root)');
  const mediaLight = parseTokens(mediaLightBlock, 'light (@media prefers-color-scheme)');
  const explicitLight = parseTokens(explicitLightBlock, 'light (:root[data-theme="light"])');

  it('meets land/ocean >= 2.0 and ocean/bg >= 1.3 in dark theme', () => {
    const landOcean = wcagContrast(dark['--globe-land'], dark['--globe-ocean']);
    const oceanBg = wcagContrast(dark['--globe-ocean'], dark['--bg']);
    expect(landOcean, `dark land/ocean contrast (${landOcean.toFixed(2)}:1)`).toBeGreaterThanOrEqual(2.0);
    expect(oceanBg, `dark ocean/bg contrast (${oceanBg.toFixed(2)}:1)`).toBeGreaterThanOrEqual(1.3);
  });

  it('meets land/ocean >= 2.0 in both light theme blocks', () => {
    const mediaLandOcean = wcagContrast(mediaLight['--globe-land'], mediaLight['--globe-ocean']);
    const explicitLandOcean = wcagContrast(explicitLight['--globe-land'], explicitLight['--globe-ocean']);
    expect(mediaLandOcean, `media light land/ocean contrast (${mediaLandOcean.toFixed(2)}:1)`).toBeGreaterThanOrEqual(
      2.0,
    );
    expect(
      explicitLandOcean,
      `explicit light land/ocean contrast (${explicitLandOcean.toFixed(2)}:1)`,
    ).toBeGreaterThanOrEqual(2.0);
  });

  it('keeps the tile-less sphere (painted with the ocean token) readable on the page background in both themes', () => {
    const darkContrast = wcagContrast(dark['--globe-ocean'], dark['--bg']);
    const lightContrast = wcagContrast(mediaLight['--globe-ocean'], mediaLight['--bg']);
    expect(darkContrast, `dark ocean-sphere/bg contrast (${darkContrast.toFixed(2)}:1)`).toBeGreaterThanOrEqual(1.3);
    expect(lightContrast, `light ocean-sphere/bg contrast (${lightContrast.toFixed(2)}:1)`).toBeGreaterThanOrEqual(2.0);
  });

  it('keeps both light theme blocks identical for globe tokens', () => {
    expect(mediaLight).toEqual(explicitLight);
  });
});
