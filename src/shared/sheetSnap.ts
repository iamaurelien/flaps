export type SheetSnap = 'peek' | 'half' | 'open';
export type SheetTarget = SheetSnap | 'closed';

export const SHEET_VELOCITY_PX_PER_MS = 0.4;
export const SHEET_FAST_VELOCITY_PX_PER_MS = 1.4;
export const SHEET_DISTANCE_RATIO = 0.25;

export interface SheetGeometry {
  /** Height of the whole sheet when fully open, in px. */
  openHeight: number;
  /** Visible height of the sheet at mid-height (`half`), in px. */
  halfHeight: number;
  /** Visible height of the sheet in its compact preview position (`peek`), in px. */
  peekHeight: number;
}

/** `translateY` of a snap, relative to the open position (0 = open). */
export function snapOffset(snap: SheetTarget, g: SheetGeometry): number {
  if (snap === 'open') return 0;
  if (snap === 'half') return Math.max(0, g.openHeight - g.halfHeight);
  if (snap === 'peek') return Math.max(0, g.openHeight - g.peekHeight);
  return g.openHeight;
}

/** Moves one detent up or down. Non-dismissible sheets clamp at `peek`. */
export function stepSnap(current: SheetSnap, direction: 'up' | 'down', dismissible = true): SheetTarget {
  if (direction === 'up') {
    if (current === 'peek') return 'half';
    return 'open';
  }
  if (current === 'open') return 'half';
  if (current === 'half') return 'peek';
  return dismissible ? 'closed' : 'peek';
}

/** Handle-tap cycle across the three detents: peek -> half -> open -> peek. */
export function cycleSnap(current: SheetSnap): SheetSnap {
  if (current === 'peek') return 'half';
  if (current === 'half') return 'open';
  return 'peek';
}

/**
 * Where a released drag lands across the three detents (`peek`, `half`, `open`) and optional `closed`.
 * - A fast flick (> 1.4 px/ms) jumps directly to `open` (upward) or `closed`/`peek` (downward).
 * - A normal flick (> 0.4 px/ms) moves one detent in the flick direction.
 * - A slow drag settles using 25% hysteresis from `start`, or jumps across two detents if dragged past midpoint.
 */
export function resolveSnap(
  start: SheetSnap,
  offset: number,
  velocity: number,
  g: SheetGeometry,
  dismissible = true,
): SheetTarget {
  if (velocity > SHEET_FAST_VELOCITY_PX_PER_MS) return dismissible ? 'closed' : 'peek';
  if (velocity < -SHEET_FAST_VELOCITY_PX_PER_MS) return 'open';
  if (velocity > SHEET_VELOCITY_PX_PER_MS) return stepSnap(start, 'down', dismissible);
  if (velocity < -SHEET_VELOCITY_PX_PER_MS) return stepSnap(start, 'up', dismissible);

  const halfAt = snapOffset('half', g);
  const peekAt = snapOffset('peek', g);
  const lowerSpan = Math.max(1, peekAt - halfAt);

  if (dismissible && offset > peekAt + g.peekHeight * SHEET_DISTANCE_RATIO) return 'closed';

  if (start === 'open') {
    if (offset > halfAt + lowerSpan * 0.5) return 'peek';
    if (offset > halfAt * SHEET_DISTANCE_RATIO) return 'half';
    return 'open';
  }
  if (start === 'half') {
    if (offset < halfAt * (1 - SHEET_DISTANCE_RATIO)) return 'open';
    if (offset > halfAt + lowerSpan * SHEET_DISTANCE_RATIO) return 'peek';
    return 'half';
  }
  // start === 'peek'
  if (offset < halfAt * 0.5) return 'open';
  if (offset < peekAt - lowerSpan * SHEET_DISTANCE_RATIO) return 'half';
  return 'peek';
}

/** Keeps a dragged offset within [open, closed] (or [open, peek] when non-dismissible). */
export function clampOffset(offset: number, g: SheetGeometry, dismissible = true): number {
  const max = dismissible ? g.openHeight : snapOffset('peek', g);
  return Math.min(max, Math.max(0, offset));
}
