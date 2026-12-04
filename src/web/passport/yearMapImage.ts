import type { YearMap } from '../../shared/passportMap.ts';
import { graticuleLines, MAP_HEIGHT, MAP_WIDTH } from '../../shared/passportMap.ts';

/**
 * Image de partage de la carte annuelle, générée côté client sur un Canvas 2D (aucune dépendance
 * d'export) : 1080×540 px, thème courant lu dans les tokens CSS. La projection elle-même est
 * faite par `buildYearMap` (testée ≤ 1 s) ; ce rendu est linéaire en le nombre de primitives.
 */

export interface ShareImageText {
  title: string;
  subtitle: string;
}

const SCALE = 3; // 360×180 → 1080×540

function token(name: string, fallback: string): string {
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export async function renderYearMapPng(map: YearMap, text: ShareImageText): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = MAP_WIDTH * SCALE;
  canvas.height = MAP_HEIGHT * SCALE + 56 * SCALE; // marge pour le titre
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas 2d indisponible');

  const bg = token('--bg', '#0c0f13');
  const surface = token('--surface', '#141920');
  const border = token('--border', '#27303c');
  const accent = token('--accent', '#34c0d2');
  const textSecondary = token('--text-secondary', '#a3aebd');
  const textPrimary = token('--text-primary', '#edf1f5');

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // titre + sous-titre (B612 Mono, comme les codes IATA de l'app)
  ctx.fillStyle = textPrimary;
  ctx.font = `700 ${15 * SCALE}px "B612 Mono", ui-monospace, monospace`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text.title, 16 * SCALE, 20 * SCALE);
  ctx.fillStyle = textSecondary;
  ctx.font = `400 ${11 * SCALE}px "IBM Plex Sans Variable", system-ui, sans-serif`;
  ctx.fillText(text.subtitle, 16 * SCALE, 38 * SCALE);

  // carte dans un panneau
  const mapTop = 52 * SCALE;
  ctx.fillStyle = surface;
  ctx.strokeStyle = border;
  ctx.lineWidth = SCALE;
  ctx.beginPath();
  ctx.roundRect(8 * SCALE, mapTop, MAP_WIDTH * SCALE - 16 * SCALE, MAP_HEIGHT * SCALE - 16 * SCALE, 8 * SCALE);
  ctx.fill();
  ctx.stroke();
  ctx.save();
  ctx.beginPath();
  ctx.rect(8 * SCALE, mapTop, MAP_WIDTH * SCALE - 16 * SCALE, MAP_HEIGHT * SCALE - 16 * SCALE);
  ctx.clip();
  ctx.translate(8 * SCALE, mapTop);
  ctx.scale(SCALE, SCALE);

  // graticule
  ctx.strokeStyle = border;
  ctx.lineWidth = 0.3;
  for (const line of graticuleLines()) {
    ctx.beginPath();
    ctx.moveTo(line[0]?.x ?? 0, line[0]?.y ?? 0);
    for (const p of line.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }

  // arcs géodésiques
  ctx.strokeStyle = accent;
  ctx.lineWidth = 0.9;
  ctx.lineCap = 'round';
  ctx.globalAlpha = 0.95;
  for (const arc of map.arcs) {
    for (const segment of arc.segments) {
      ctx.beginPath();
      ctx.moveTo(segment[0]?.x ?? 0, segment[0]?.y ?? 0);
      for (const p of segment.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;

  // aéroports + étiquettes IATA
  ctx.font = `400 ${5 * 1.4}px "B612 Mono", ui-monospace, monospace`;
  for (const airport of map.airports) {
    ctx.beginPath();
    ctx.arc(airport.x, airport.y, 1.7, 0, Math.PI * 2);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    if (map.airports.length <= 30) {
      ctx.fillStyle = textSecondary;
      ctx.fillText(airport.iata, airport.x + 2.6, airport.y + 1.2);
    }
  }
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('toBlob a échoué');
  return blob;
}
