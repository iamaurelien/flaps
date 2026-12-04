/**
 * Décor « papier de sécurité » du passeport : géométrie pure et déterministe (aucun hasard), partagée
 * entre l'écran (SVG, un `<pattern>` par famille) et l'image de partage (Canvas via `Path2D`).
 * Les chemins sont générés une fois ; le DOM n'en porte que quelques nœuds.
 */

export type GuillocheTone = 'teal' | 'gold' | 'violet';

export interface GuillocheFamily {
  tone: GuillocheTone;
  /** Tuile du motif, en px : raccord sans couture horizontal et vertical. */
  width: number;
  height: number;
  /** Épaisseur de trait (0,4 à 0,8 px) et opacité (0,10 à 0,25) demandées par le cahier des charges. */
  strokeWidth: number;
  opacity: number;
  /** Chemin SVG (plusieurs sous-chemins `M … L …`). */
  d: string;
}

interface WaveSpec {
  tone: GuillocheTone;
  width: number;
  height: number;
  lines: number;
  /** Nombres entiers d'ondulations par tuile : garantit le raccord horizontal. */
  waves: [number, number];
  amplitude: [number, number];
  /** Décalage de phase entre deux lignes consécutives (radians) : crée l'effet de tissage. */
  phaseStep: number;
  strokeWidth: number;
  opacity: number;
}

const WAVE_SPECS: readonly WaveSpec[] = [
  {
    tone: 'teal',
    width: 96,
    height: 48,
    lines: 6,
    waves: [2, 5],
    amplitude: [5, 2.2],
    phaseStep: 0.55,
    strokeWidth: 0.4,
    opacity: 0.12,
  },
  {
    tone: 'gold',
    width: 120,
    height: 60,
    lines: 4,
    waves: [3, 7],
    amplitude: [7, 2.6],
    phaseStep: 0.8,
    strokeWidth: 0.5,
    opacity: 0.14,
  },
  {
    tone: 'violet',
    width: 72,
    height: 36,
    lines: 4,
    waves: [1, 4],
    amplitude: [4.5, 1.8],
    phaseStep: 0.4,
    strokeWidth: 0.6,
    opacity: 0.14,
  },
];

const r1 = (n: number): string => String(Math.round(n * 10) / 10);

/** Une tuile de lignes ondulées : lignes `k = -1 … lines` pour que les bords se raccordent verticalement. */
export function guillocheTile(
  spec: Pick<WaveSpec, 'width' | 'height' | 'lines' | 'waves' | 'amplitude' | 'phaseStep'>,
): string {
  const { width, height, lines, waves, amplitude, phaseStep } = spec;
  const spacing = height / lines;
  const samples = Math.max(24, waves[1] * 8);
  let d = '';
  for (let k = -1; k <= lines; k++) {
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const x = t * width;
      const phase = k * phaseStep;
      const y =
        k * spacing +
        amplitude[0] * Math.sin(2 * Math.PI * waves[0] * t + phase) +
        amplitude[1] * Math.sin(2 * Math.PI * waves[1] * t - 2 * phase);
      d += `${i === 0 ? 'M' : 'L'}${r1(x)} ${r1(y)}`;
    }
  }
  return d;
}

/** Les trois familles de guilloche superposées (turquoise, or, violet). */
export function guillocheFamilies(): GuillocheFamily[] {
  return WAVE_SPECS.map((spec) => ({
    tone: spec.tone,
    width: spec.width,
    height: spec.height,
    strokeWidth: spec.strokeWidth,
    opacity: spec.opacity,
    d: guillocheTile(spec),
  }));
}

export interface RosetteSpec {
  /** Rayon du cercle fixe, du cercle roulant et distance du point traceur (hypotrochoïde). */
  outer: number;
  rolling: number;
  pen: number;
  /** Rayon du dessin final (le chemin est normalisé pour tenir dans ce rayon, centré sur 0,0). */
  radius: number;
  stepsPerTurn?: number;
}

/** Rosette : hypotrochoïde fermée, centrée sur (0,0), contenue dans `radius`. */
export function rosettePath({ outer, rolling, pen, radius, stepsPerTurn = 72 }: RosetteSpec): string {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const turns = rolling / gcd(outer, rolling);
  const steps = turns * stepsPerTurn;
  const diff = outer - rolling;
  const maxExtent = diff + pen;
  const k = radius / maxExtent;
  let d = '';
  for (let i = 0; i <= steps; i++) {
    const theta = (2 * Math.PI * turns * i) / steps;
    const x = (diff * Math.cos(theta) + pen * Math.cos((diff / rolling) * theta)) * k;
    const y = (diff * Math.sin(theta) - pen * Math.sin((diff / rolling) * theta)) * k;
    d += `${i === 0 ? 'M' : 'L'}${r1(x)} ${r1(y)}`;
  }
  return `${d}Z`;
}

/** Deux rosettes concentriques (turquoise et or) pour l'angle de la page. */
export const ROSETTES: readonly { tone: GuillocheTone; spec: RosetteSpec }[] = [
  { tone: 'teal', spec: { outer: 60, rolling: 7, pen: 40, radius: 46 } },
  { tone: 'gold', spec: { outer: 60, rolling: 11, pen: 26, radius: 34 } },
];

/** Pas de la trame de points (px) et rayon des points. */
export const DOT_GRID = { step: 6, radius: 0.45 } as const;

/** Hauteur de ligne du micro-texte (px) : police de 3 px. */
export const MICROTEXT_SIZE = 3;

/** Texte du micro-texte, répété pour remplir une tuile. */
export function microTextTile(unit: string, repeat = 8): string {
  return `${unit} `.repeat(repeat).trimEnd();
}

/** Silhouette d'avion de l'emblème (boîte 24×24, nez en haut), partagée par le SVG de l'écran et le Canvas du partage. */
export const EMBLEM_PLANE_PATH =
  'M12 3l2.2 6.8L20 12.5v2l-5.8-1.4-.4 5 2.2 1.6V21l-4-1-4 1v-1.3l2.2-1.6-.4-5L4 14.5v-2l5.8-2.7L12 3z';
