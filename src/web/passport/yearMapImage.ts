import type { YearMap } from '../../shared/passportMap.ts';
import { graticuleLines, MAP_WIDTH, shareImageLayout } from '../../shared/passportMap.ts';

/** Image de partage de la carte annuelle : Canvas 2D client (zéro dépendance), thème courant lu dans les tokens CSS. Mise en page pure testée dans `shareImageLayout` (aucun point de la carte rogné) ; le rendu est linéaire en le nombre de primitives. */

function token(name: string, fallback: string): string {
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** Attend les polices auto-hébergées pour que le titre soit en B612 Mono dès le premier partage. */
async function ensureFonts(scale: number): Promise<void> {
  try {
    await Promise.all([
      document.fonts.load(`700 ${15 * scale}px "B612 Mono"`),
      document.fonts.load(`400 ${11 * scale}px "IBM Plex Sans Variable"`),
      document.fonts.load(`${7}px "B612 Mono"`),
    ]);
  } catch {
    // repli sur les polices système si le chargement échoue
  }
}

export async function renderYearMapPng(map: YearMap, text: { title: string; subtitle: string }): Promise<Blob> {
  const layout = shareImageLayout(3);
  const { scale } = layout;
  await ensureFonts(scale);

  const canvas = document.createElement('canvas');
  canvas.width = layout.canvasWidth;
  canvas.height = layout.canvasHeight;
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
  ctx.fillStyle = textPrimary;
  ctx.font = `700 ${15 * scale}px "B612 Mono", ui-monospace, monospace`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text.title, layout.mapLeft, 20 * scale);
  ctx.fillStyle = textSecondary;
  ctx.font = `400 ${11 * scale}px "IBM Plex Sans Variable", system-ui, sans-serif`;
  ctx.fillText(text.subtitle, layout.mapLeft, 38 * scale);

  // fond + clip de la carte : exactement l'espace 360×180 mis à l'échelle, rien n'est rogné
  ctx.fillStyle = surface;
  ctx.fillRect(layout.mapLeft, layout.mapTop, layout.mapWidth, layout.mapHeight);
  ctx.strokeStyle = border;
  ctx.lineWidth = scale;
  ctx.strokeRect(layout.mapLeft, layout.mapTop, layout.mapWidth, layout.mapHeight);
  ctx.save();
  ctx.beginPath();
  ctx.rect(layout.mapLeft, layout.mapTop, layout.mapWidth, layout.mapHeight);
  ctx.clip();
  ctx.translate(layout.mapLeft, layout.mapTop);
  ctx.scale(scale, scale);

  ctx.strokeStyle = border;
  ctx.lineWidth = 0.3;
  for (const line of graticuleLines()) {
    ctx.beginPath();
    ctx.moveTo(line[0]?.x ?? 0, line[0]?.y ?? 0);
    for (const p of line.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
  }

  ctx.strokeStyle = accent;
  ctx.lineWidth = 0.9;
  ctx.lineCap = 'round';
  for (const arc of map.arcs) {
    for (const segment of arc.segments) {
      ctx.beginPath();
      ctx.moveTo(segment[0]?.x ?? 0, segment[0]?.y ?? 0);
      for (const p of segment.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
  }

  ctx.font = `${5 * 1.4}px "B612 Mono", ui-monospace, monospace`;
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
      // étiquette calée dans le bord droit si l'aéroport est proche de 360°
      ctx.fillText(airport.iata, Math.min(airport.x + 2.6, MAP_WIDTH - 11), airport.y + 1.2);
    }
  }
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('toBlob a échoué');
  return blob;
}
