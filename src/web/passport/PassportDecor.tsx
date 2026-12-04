import {
  DOT_GRID,
  guillocheFamilies,
  MICROTEXT_SIZE,
  microTextTile,
  ROSETTES,
  rosettePath,
} from '../../shared/passportDecor.ts';

/**
 * Décor « papier de sécurité » de la page intérieure. Tout est généré par le code et défini une fois dans
 * `<defs>` (un `<pattern>` par famille de guilloche, un pour la trame de points, un pour le micro-texte) :
 * une vingtaine de nœuds au total, quelle que soit la hauteur de la page. Les couleurs viennent des classes CSS
 * (`.pp-g--teal`…), jamais de styles inline (CSP).
 */

const FAMILIES = guillocheFamilies();
const ROSETTE_PATHS = ROSETTES.map((r) => ({ tone: r.tone, d: rosettePath(r.spec) }));
/** Largeur de tuile du micro-texte : 8 répétitions de la devise, police mono de 3 px (≈ 0,6 em par caractère). */
const MICRO_REPEAT = 8;

export function PassportDecor({ idPrefix, microText }: { idPrefix: string; microText: string }) {
  const tile = microTextTile(microText, MICRO_REPEAT);
  const microWidth = Math.round(tile.length * MICROTEXT_SIZE * 0.6);
  const guilloche = (tone: string) => `${idPrefix}-g-${tone}`;
  return (
    <>
      <svg class="pp-decor" aria-hidden="true" focusable="false" width="100%" height="100%">
        <defs>
          {FAMILIES.map((f) => (
            <pattern id={guilloche(f.tone)} width={f.width} height={f.height} patternUnits="userSpaceOnUse">
              <path class={`pp-g pp-g--${f.tone}`} d={f.d} stroke-width={f.strokeWidth} opacity={f.opacity} />
            </pattern>
          ))}
          <pattern id={`${idPrefix}-dots`} width={DOT_GRID.step} height={DOT_GRID.step} patternUnits="userSpaceOnUse">
            <circle class="pp-dot" cx={DOT_GRID.step / 2} cy={DOT_GRID.step / 2} r={DOT_GRID.radius} />
          </pattern>
          <pattern
            id={`${idPrefix}-micro`}
            width={microWidth}
            height={MICROTEXT_SIZE + 1}
            patternUnits="userSpaceOnUse"
          >
            <text
              class="pp-micro"
              x="0"
              y={MICROTEXT_SIZE}
              font-size={MICROTEXT_SIZE}
              textLength={microWidth}
              lengthAdjust="spacing"
            >
              {tile}
            </text>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill={`url(#${idPrefix}-dots)`} />
        {FAMILIES.map((f) => (
          <rect width="100%" height="100%" fill={`url(#${guilloche(f.tone)})`} />
        ))}
        <rect width="100%" height={MICROTEXT_SIZE + 1} fill={`url(#${idPrefix}-micro)`} />
        <rect
          y="100%"
          width="100%"
          height={MICROTEXT_SIZE + 1}
          transform={`translate(0 -${MICROTEXT_SIZE + 1})`}
          fill={`url(#${idPrefix}-micro)`}
        />
      </svg>
      <svg class="pp-rosette" viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">
        {ROSETTE_PATHS.map((r) => (
          <path class={`pp-g pp-g--${r.tone}`} d={r.d} />
        ))}
      </svg>
    </>
  );
}
