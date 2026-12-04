/** Emblème du passeport : globe stylisé (méridiens, parallèles) et avion, en SVG inline (aucune image externe). */
import { EMBLEM_PLANE_PATH } from '../../shared/passportDecor.ts';

export function Emblem({ class: className }: { class?: string }) {
  return (
    <svg
      class={className ? `pp-emblem ${className}` : 'pp-emblem'}
      viewBox="0 0 100 100"
      aria-hidden="true"
      focusable="false"
    >
      <g class="pp-emblem-lines">
        <circle cx="50" cy="50" r="44" />
        <ellipse cx="50" cy="50" rx="18" ry="44" />
        <ellipse cx="50" cy="50" rx="34" ry="44" />
        <path d="M6 50h88M12 28h76M12 72h76M50 6v88" />
      </g>
      <ellipse class="pp-emblem-orbit" cx="50" cy="50" rx="49" ry="15" transform="rotate(-24 50 50)" />
      <path
        class="pp-emblem-plane"
        transform="translate(50 50) rotate(42) scale(2.5) translate(-12 -12)"
        d={EMBLEM_PLANE_PATH}
      />
    </svg>
  );
}
