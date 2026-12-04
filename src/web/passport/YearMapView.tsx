import { LAND_PATH } from '../../shared/landPath.ts';
import { arcsPath, graticulePath, MAP_HEIGHT, MAP_WIDTH, placeLabels, type YearMap } from '../../shared/passportMap.ts';

/** Corps des étiquettes IATA en unités de carte : ≈ 6,5 px à 360 px de large, le minimum lisible. */
export const LABEL_FONT = 6.5;
export const DOT_RADIUS = 1.8;
/** Étiquettes IATA seulement si la carte reste lisible. */
export const MAX_LABELS = 30;

const GRATICULE = graticulePath();

export interface YearMapViewProps {
  map: YearMap;
  label: string;
  summary: string;
}

/**
 * Carte annuelle : continents (Natural Earth, aplat + liseré), graticule discrète, arcs géodésiques en
 * dégradé turquoise avec halo, aéroports en points, étiquettes IATA sans chevauchement. Une douzaine de
 * nœuds quel que soit le nombre de vols (arcs et graticule fusionnés en un chemin chacun).
 */
export function YearMapView({ map, label, summary }: YearMapViewProps) {
  const arcs = arcsPath(map);
  const labels = placeLabels(map.airports, { fontSize: LABEL_FONT, maxLabels: MAX_LABELS, dotRadius: DOT_RADIUS });
  return (
    <svg class="pp-map" viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`} role="img" aria-label={label}>
      <title>{label}</title>
      <desc>{summary}</desc>
      <defs>
        <linearGradient id="pp-arc-gradient" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2={MAP_WIDTH} y2="0">
          <stop offset="0" class="pp-arc-stop-a" />
          <stop offset="1" class="pp-arc-stop-b" />
        </linearGradient>
      </defs>
      <rect class="pp-map-ocean" width={MAP_WIDTH} height={MAP_HEIGHT} />
      <path class="pp-map-grid" d={GRATICULE} />
      <path class="pp-map-land" d={LAND_PATH} transform="scale(0.5)" />
      <path class="pp-map-halo" d={arcs} />
      <path class="pp-map-arc" d={arcs} data-arc-count={map.arcs.length} stroke="url(#pp-arc-gradient)" />
      {map.airports.map((airport) => (
        <circle class="pp-map-dot" cx={airport.x} cy={airport.y} r={DOT_RADIUS} key={airport.iata} />
      ))}
      {labels.map((l) => (
        <text class="pp-map-label" x={l.x} y={l.y} text-anchor={l.anchor} font-size={LABEL_FONT} key={l.iata}>
          {l.iata}
        </text>
      ))}
    </svg>
  );
}
