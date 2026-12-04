import { LAND_PATH } from '../../shared/landPath.ts';
import {
  DOT_GRID,
  EMBLEM_PLANE_PATH,
  guillocheFamilies,
  MICROTEXT_SIZE,
  microTextTile,
  ROSETTES,
  rosettePath,
} from '../../shared/passportDecor.ts';
import type { PassportDocument } from '../../shared/passportDocument.ts';
import {
  arcsPath,
  graticulePath,
  MAP_HEIGHT,
  MAP_WIDTH,
  placeLabels,
  shareImageLayout,
} from '../../shared/passportMap.ts';
import { DOT_RADIUS, LABEL_FONT, MAX_LABELS } from './YearMapView.tsx';

/**
 * Image de partage du passeport : Canvas 2D client (zéro dépendance) qui reprend l'identité de l'écran (mêmes
 * continents, mêmes arcs, mêmes chemins de guilloche, même typographie) et lit ses couleurs dans les variables
 * `--pp-*` du document. Mise en page pure et testée dans `shareImageLayout` ; rendu linéaire en le nombre d'arcs.
 */

export interface ShareImageInput {
  /** Élément qui porte les variables `--pp-*` (la page du passeport). */
  root: Element;
  title: string;
  subtitle: string;
  microText: string;
  /** Les drapeaux emoji sont-ils rendus par ce navigateur ? Sinon, le code ISO les remplace. */
  flagsAsEmoji: boolean;
  stats: readonly { value: string; label: string }[];
  flags: readonly { code: string; emoji: string | null }[];
}

const EMOJI_FONTS = '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
const MAX_FLAGS = 20;

/** Attend les polices auto-hébergées pour que le texte soit en B612 Mono / IBM Plex Sans dès le premier partage. */
async function ensureFonts(): Promise<void> {
  try {
    await Promise.all([
      document.fonts.load('700 16px "B612 Mono"'),
      document.fonts.load('400 16px "B612 Mono"'),
      document.fonts.load('700 16px "IBM Plex Sans Variable"'),
      document.fonts.load('400 16px "IBM Plex Sans Variable"'),
    ]);
  } catch {
    // repli sur les polices système si le chargement échoue
  }
}

interface Palette {
  paper: string;
  ink: string;
  ink2: string;
  ink3: string;
  gold: string;
  teal: string;
  violet: string;
  ocean: string;
  land: string;
  coast: string;
  arcA: string;
  arcB: string;
  band: string;
  mono: string;
  sans: string;
}

function readPalette(root: Element): Palette {
  const cs = window.getComputedStyle(root);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    paper: v('--pp-paper', '#0d1620'),
    ink: v('--pp-ink', '#edf1f5'),
    ink2: v('--pp-ink-2', '#b4bfcc'),
    ink3: v('--pp-ink-3', '#93a2b4'),
    gold: v('--pp-gold', '#d9b866'),
    teal: v('--pp-teal', '#34c0d2'),
    violet: v('--pp-violet', '#9a8cf0'),
    ocean: v('--pp-ocean', '#08131c'),
    land: v('--pp-land', '#243a4e'),
    coast: v('--pp-coast', '#6f8ca6'),
    arcA: v('--pp-arc-a', '#34c0d2'),
    arcB: v('--pp-arc-b', '#9bebf4'),
    band: v('--pp-band', 'rgba(255,255,255,0.05)'),
    mono: v('--font-mono', '"B612 Mono", ui-monospace, monospace'),
    sans: v('--font-sans', '"IBM Plex Sans Variable", system-ui, sans-serif'),
  };
}

/**
 * Rectangle arrondi. `CanvasRenderingContext2D.roundRect` n'existe que depuis Safari 16 / Chrome 99 : sans lui
 * (iOS plus ancien), on trace les mêmes coins avec `arcTo` plutôt que d'échouer au partage.
 */
export function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function polyline(ctx: CanvasRenderingContext2D, d: string): void {
  ctx.stroke(new Path2D(d));
}

/** Guilloche : une tuile par famille, tracée avec les mêmes chemins que le SVG, répétée en motif. */
function paintDecor(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scale: number,
  p: Palette,
  microText: string,
): void {
  const tones: Record<string, string> = { teal: p.teal, gold: p.gold, violet: p.violet };
  for (const f of guillocheFamilies()) {
    const tile = document.createElement('canvas');
    tile.width = Math.ceil(f.width * scale);
    tile.height = Math.ceil(f.height * scale);
    const t = tile.getContext('2d');
    if (!t) continue;
    t.scale(scale, scale);
    t.strokeStyle = tones[f.tone] ?? p.teal;
    t.globalAlpha = f.opacity;
    t.lineWidth = f.strokeWidth;
    polyline(t, f.d);
    const pattern = ctx.createPattern(tile, 'repeat');
    if (!pattern) continue;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
  }
  // trame de points
  const dot = document.createElement('canvas');
  const step = Math.round(DOT_GRID.step * scale);
  dot.width = step;
  dot.height = step;
  const dctx = dot.getContext('2d');
  if (dctx) {
    dctx.fillStyle = p.ink;
    dctx.globalAlpha = 0.12;
    dctx.beginPath();
    dctx.arc(step / 2, step / 2, DOT_GRID.radius * scale, 0, Math.PI * 2);
    dctx.fill();
    const pattern = ctx.createPattern(dot, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, w, h);
    }
  }
  // rosettes dans l'angle haut-droit
  ctx.save();
  ctx.translate(w - 4 * scale, 6 * scale);
  ctx.scale(scale * 1.5, scale * 1.5);
  ctx.globalAlpha = 0.2;
  ctx.lineWidth = 0.35;
  for (const r of ROSETTES) {
    ctx.strokeStyle = r.tone === 'gold' ? p.gold : p.teal;
    polyline(ctx, rosettePath(r.spec));
  }
  ctx.restore();
  // micro-texte en haut et en bas
  ctx.save();
  ctx.globalAlpha = 0.5;
  ctx.fillStyle = p.gold;
  ctx.font = `${MICROTEXT_SIZE * scale}px ${p.mono}`;
  ctx.textBaseline = 'top';
  const line = `${microTextTile(microText, 14)} `.repeat(2);
  ctx.fillText(line, 0, 0);
  ctx.fillText(line, 0, h - (MICROTEXT_SIZE + 0.5) * scale);
  ctx.restore();
}

function drawEmblem(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, p: Palette): void {
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / 100, size / 100);
  ctx.strokeStyle = p.gold;
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(50, 50, 44, 0, Math.PI * 2);
  ctx.stroke();
  ctx.lineWidth = 1.6;
  for (const rx of [18, 34]) {
    ctx.beginPath();
    ctx.ellipse(50, 50, rx, 44, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.stroke(new Path2D('M6 50h88M12 28h76M12 72h76M50 6v88'));
  ctx.save();
  ctx.translate(50, 50);
  ctx.rotate((-24 * Math.PI) / 180);
  ctx.setLineDash([3, 4]);
  ctx.beginPath();
  ctx.ellipse(0, 0, 49, 15, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
  ctx.translate(50, 50);
  ctx.rotate((42 * Math.PI) / 180);
  ctx.scale(2.5, 2.5);
  ctx.translate(-12, -12);
  const plane = new Path2D(EMBLEM_PLANE_PATH);
  ctx.lineWidth = 1;
  ctx.strokeStyle = p.paper;
  ctx.stroke(plane);
  ctx.fillStyle = p.gold;
  ctx.fill(plane);
  ctx.restore();
}

/** « 35 186 km » : chiffres en gras, unités en léger, réduit pour tenir dans `maxWidth`. */
function drawStatValue(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  p: Palette,
): void {
  const parts = text.split(/(\d(?:[\d\s\u00a0\u202f.,]*\d)?)/).filter((s) => s !== '');
  const measure = (size: number) => {
    let total = 0;
    for (const part of parts) {
      const digits = /\d/.test(part);
      ctx.font = digits ? `700 ${size}px ${p.sans}` : `400 ${size * 0.6}px ${p.sans}`;
      total += ctx.measureText(part).width;
    }
    return total;
  };
  let size = 21;
  const natural = measure(size);
  if (natural > maxWidth) size = Math.max(10, (size * maxWidth) / natural);
  let cursor = x;
  for (const part of parts) {
    const digits = /\d/.test(part);
    ctx.font = digits ? `700 ${size}px ${p.sans}` : `400 ${size * 0.6}px ${p.sans}`;
    ctx.fillStyle = digits ? p.ink : p.ink2;
    ctx.fillText(part, cursor, y);
    cursor += ctx.measureText(part).width;
  }
}

export async function renderYearMapPng(doc: PassportDocument, input: ShareImageInput): Promise<Blob> {
  const layout = shareImageLayout(3);
  const { scale: S } = layout;
  await ensureFonts();

  const canvas = document.createElement('canvas');
  canvas.width = layout.canvasWidth;
  canvas.height = layout.canvasHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d indisponible');
  const p = readPalette(input.root);

  ctx.fillStyle = p.paper;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  paintDecor(ctx, canvas.width, canvas.height, S, p, input.microText);

  // tout ce qui suit est exprimé en unités de carte (1 unité = S px)
  ctx.scale(S, S);
  ctx.textBaseline = 'alphabetic';
  const left = layout.mapLeft / S;
  const right = left + MAP_WIDTH;

  // en-tête : sceau, titre multilingue, sous-titre, nom et année
  drawEmblem(ctx, left + 18, layout.headerTop / S + 18, 36, p);
  ctx.fillStyle = p.ink;
  ctx.font = `700 11px ${p.mono}`;
  ctx.fillText(input.title, left + 46, layout.headerTop / S + 14);
  ctx.fillStyle = p.ink3;
  ctx.font = `400 7px ${p.sans}`;
  ctx.fillText(input.subtitle, left + 46, layout.headerTop / S + 25);
  ctx.fillStyle = p.ink;
  ctx.font = `700 12px ${p.sans}`;
  const nameMax = MAP_WIDTH - 70;
  ctx.fillText(fitText(ctx, doc.name.toLocaleUpperCase(), nameMax), left, layout.mapTop / S - 8);
  ctx.fillStyle = p.gold;
  ctx.font = `700 20px ${p.mono}`;
  ctx.textAlign = 'right';
  ctx.fillText(String(doc.year), right, layout.mapTop / S - 8);
  ctx.textAlign = 'left';

  // carte : mêmes continents, mêmes arcs que l'écran
  const mapTop = layout.mapTop / S;
  ctx.save();
  ctx.beginPath();
  roundedRect(ctx, left, mapTop, MAP_WIDTH, MAP_HEIGHT, 4);
  ctx.clip();
  ctx.fillStyle = p.ocean;
  ctx.fillRect(left, mapTop, MAP_WIDTH, MAP_HEIGHT);
  ctx.translate(left, mapTop);
  ctx.strokeStyle = p.ink;
  ctx.globalAlpha = 0.07;
  ctx.lineWidth = 0.3;
  polyline(ctx, graticulePath());
  ctx.globalAlpha = 1;
  ctx.save();
  ctx.scale(0.5, 0.5);
  const land = new Path2D(LAND_PATH);
  ctx.fillStyle = p.land;
  ctx.fill(land);
  ctx.strokeStyle = p.coast;
  ctx.lineWidth = 1;
  ctx.lineJoin = 'round';
  ctx.stroke(land);
  ctx.restore();
  const arcs = arcsPath(doc.map);
  if (arcs) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = p.arcA;
    ctx.globalAlpha = 0.2;
    ctx.lineWidth = 3.6;
    polyline(ctx, arcs);
    const gradient = ctx.createLinearGradient(0, 0, MAP_WIDTH, 0);
    gradient.addColorStop(0, p.arcA);
    gradient.addColorStop(1, p.arcB);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = gradient;
    ctx.lineWidth = 1.2;
    polyline(ctx, arcs);
  }
  for (const airport of doc.map.airports) {
    ctx.beginPath();
    ctx.arc(airport.x, airport.y, DOT_RADIUS, 0, Math.PI * 2);
    ctx.fillStyle = p.ink;
    ctx.fill();
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = p.arcA;
    ctx.stroke();
  }
  ctx.font = `400 ${LABEL_FONT}px ${p.mono}`;
  ctx.lineJoin = 'round';
  for (const l of placeLabels(doc.map.airports, {
    fontSize: LABEL_FONT,
    maxLabels: MAX_LABELS,
    dotRadius: DOT_RADIUS,
  })) {
    ctx.textAlign = l.anchor === 'start' ? 'left' : l.anchor === 'end' ? 'right' : 'center';
    ctx.strokeStyle = p.ocean;
    ctx.lineWidth = 1.8;
    ctx.strokeText(l.iata, l.x, l.y);
    ctx.fillStyle = p.ink;
    ctx.fillText(l.iata, l.x, l.y);
  }
  ctx.textAlign = 'left';
  ctx.restore();
  ctx.strokeStyle = p.gold;
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  roundedRect(ctx, left, mapTop, MAP_WIDTH, MAP_HEIGHT, 4);
  ctx.stroke();
  ctx.globalAlpha = 1;

  // drapeaux : pastilles rondes, centrées ; au-delà de MAX_FLAGS, un « +n »
  const flags = input.flags.slice(0, MAX_FLAGS);
  const extra = input.flags.length - flags.length;
  if (flags.length > 0) {
    const gap = 3;
    const d = Math.min(24, (MAP_WIDTH - gap * (flags.length - 1) - (extra > 0 ? 24 : 0)) / flags.length);
    const total = flags.length * d + (flags.length - 1) * gap + (extra > 0 ? 24 : 0);
    let x = left + (MAP_WIDTH - total) / 2;
    const cy = layout.flagsTop / S + layout.flagsHeight / S / 2;
    for (const flag of flags) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(x + d / 2, cy, d / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = p.ocean;
      ctx.fillRect(x, cy - d / 2, d, d);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (input.flagsAsEmoji && flag.emoji) {
        ctx.font = `${d * 1.1}px ${EMOJI_FONTS}`;
        ctx.fillStyle = '#fff';
        ctx.fillText(flag.emoji, x + d / 2, cy + d * 0.04);
      } else {
        ctx.font = `700 ${d * 0.42}px ${p.mono}`;
        ctx.fillStyle = p.ink;
        ctx.fillText(flag.code, x + d / 2, cy);
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x + d / 2, cy, d / 2, 0, Math.PI * 2);
      ctx.strokeStyle = p.gold;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      x += d + gap;
    }
    if (extra > 0) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 9px ${p.mono}`;
      ctx.fillStyle = p.ink2;
      ctx.fillText(`+${extra}`, x + 2, cy);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
  }

  // statistiques : 3 colonnes × 2 rangées
  const colW = MAP_WIDTH / 3;
  input.stats.slice(0, 6).forEach((stat, i) => {
    const col = i % 3;
    const row = Math.floor(i / 3);
    const x = left + col * colW;
    const top = layout.statsTop / S + (row * layout.statsRowHeight) / S;
    ctx.fillStyle = p.ink3;
    ctx.font = `600 6px ${p.sans}`;
    ctx.fillText(stat.label.toLocaleUpperCase(), x, top + 8);
    drawStatValue(ctx, stat.value, x, top + 28, colW - 8, p);
  });

  // bande MRZ décorative
  const mrzTop = layout.mrzTop / S;
  ctx.fillStyle = p.band;
  ctx.fillRect(left, mrzTop, MAP_WIDTH, 28);
  ctx.fillStyle = p.ink2;
  ctx.font = `400 12px ${p.mono}`;
  const naturalMrz = ctx.measureText(doc.mrz[0]).width;
  const mrzSize = (12 * (MAP_WIDTH - 8)) / naturalMrz;
  ctx.font = `400 ${mrzSize}px ${p.mono}`;
  ctx.fillText(doc.mrz[0], left + 4, mrzTop + 11.5);
  ctx.fillText(doc.mrz[1], left + 4, mrzTop + 23.5);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('toBlob a échoué');
  return blob;
}

/** Raccourcit un texte avec « … » pour qu'il tienne dans `maxWidth` (police déjà réglée sur le contexte). */
function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) out = out.slice(0, -1);
  return `${out}…`;
}
