export type SheetSnap = 'peek' | 'open';
export type SheetTarget = SheetSnap | 'closed';

export const SHEET_VELOCITY_PX_PER_MS = 0.4;
export const SHEET_DISTANCE_RATIO = 0.25;

export interface SheetGeometry {
  /** Height of the whole sheet when open, in px. */
  openHeight: number;
  /** Visible height of the sheet in its preview position, in px. */
  peekHeight: number;
}

/** `translateY` of a snap, relative to the open position (0 = open). */
export function snapOffset(snap: SheetTarget, g: SheetGeometry): number {
  if (snap === 'open') return 0;
  return snap === 'peek' ? g.openHeight - g.peekHeight : g.openHeight;
}

/**
 * Where a released drag lands. `start` is the snap at pointer-down, `offset` the offset at release
 * and `velocity` the downward speed in px/ms (negative = upward). A flick faster than 0.4 px/ms moves one step;
 * a slower drag moves when it covers 25 % of the distance, and dragging below the preview closes.
 */
export function resolveSnap(start: SheetSnap, offset: number, velocity: number, g: SheetGeometry): SheetTarget {
  const peekAt = snapOffset('peek', g);
  if (velocity > SHEET_VELOCITY_PX_PER_MS) return start === 'open' ? 'peek' : 'closed';
  if (velocity < -SHEET_VELOCITY_PX_PER_MS) return 'open';

  if (offset > peekAt + g.peekHeight * SHEET_DISTANCE_RATIO) return 'closed';
  if (start === 'open') return offset > peekAt * SHEET_DISTANCE_RATIO ? 'peek' : 'open';
  return offset < peekAt * (1 - SHEET_DISTANCE_RATIO) ? 'open' : 'peek';
}

/** Keeps a dragged offset within [open, closed]. */
export function clampOffset(offset: number, g: SheetGeometry): number {
  return Math.min(g.openHeight, Math.max(0, offset));
}
