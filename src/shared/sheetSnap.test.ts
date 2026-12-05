import { describe, expect, it } from 'vitest';
import { clampOffset, cycleSnap, resolveSnap, type SheetGeometry, snapOffset, stepSnap } from './sheetSnap.ts';

const G: SheetGeometry = { openHeight: 600, halfHeight: 360, peekHeight: 120 };
const HALF_AT = 240;
const PEEK_AT = 480;

describe('snapOffset / clampOffset', () => {
  it('maps all 3 detents and closed to translateY offsets', () => {
    expect(snapOffset('open', G)).toBe(0);
    expect(snapOffset('half', G)).toBe(HALF_AT);
    expect(snapOffset('peek', G)).toBe(PEEK_AT);
    expect(snapOffset('closed', G)).toBe(600);
  });

  it('clamps between open and closed when dismissible, or open and peek when persistent', () => {
    expect(clampOffset(-20, G)).toBe(0);
    expect(clampOffset(300, G)).toBe(300);
    expect(clampOffset(900, G)).toBe(600);
    expect(clampOffset(550, G, false)).toBe(PEEK_AT);
    expect(clampOffset(-10, G, false)).toBe(0);
  });
});

describe('stepSnap / cycleSnap', () => {
  it('steps one detent up or down and respects dismissible', () => {
    expect(stepSnap('peek', 'up')).toBe('half');
    expect(stepSnap('half', 'up')).toBe('open');
    expect(stepSnap('open', 'up')).toBe('open');
    expect(stepSnap('open', 'down')).toBe('half');
    expect(stepSnap('half', 'down')).toBe('peek');
    expect(stepSnap('peek', 'down', true)).toBe('closed');
    expect(stepSnap('peek', 'down', false)).toBe('peek');
  });

  it('cycles peek -> half -> open -> peek on handle tap', () => {
    expect(cycleSnap('peek')).toBe('half');
    expect(cycleSnap('half')).toBe('open');
    expect(cycleSnap('open')).toBe('peek');
  });
});

describe('resolveSnap (3 detents)', () => {
  it('moves one step on normal flick (> 0.4 px/ms)', () => {
    expect(resolveSnap('open', 5, 0.45, G)).toBe('half');
    expect(resolveSnap('half', HALF_AT + 5, 0.45, G)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT + 5, 0.45, G)).toBe('closed');
    expect(resolveSnap('peek', PEEK_AT + 5, 0.45, G, false)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT - 5, -0.45, G)).toBe('half');
    expect(resolveSnap('half', HALF_AT - 5, -0.45, G)).toBe('open');
    expect(resolveSnap('open', 0, -0.9, G)).toBe('open');
  });

  it('jumps directly to extremes on fast flick (> 1.4 px/ms)', () => {
    expect(resolveSnap('open', 20, 1.5, G, true)).toBe('closed');
    expect(resolveSnap('open', 20, 1.5, G, false)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT - 20, -1.5, G)).toBe('open');
  });

  it('ignores speeds at or below 0.4 px/ms and falls back to distance', () => {
    expect(resolveSnap('open', 10, 0.4, G)).toBe('open');
    expect(resolveSnap('half', HALF_AT + 10, 0.4, G)).toBe('half');
    expect(resolveSnap('peek', PEEK_AT - 10, -0.4, G)).toBe('peek');
  });

  it('settles slow drags from open to open, half, peek, or closed', () => {
    expect(resolveSnap('open', HALF_AT * 0.25 - 1, 0, G)).toBe('open');
    expect(resolveSnap('open', HALF_AT * 0.25 + 1, 0, G)).toBe('half');
    expect(resolveSnap('open', HALF_AT + (PEEK_AT - HALF_AT) * 0.5 + 1, 0, G)).toBe('peek');
    expect(resolveSnap('open', PEEK_AT + 120 * 0.25 + 1, 0, G, true)).toBe('closed');
    expect(resolveSnap('open', PEEK_AT + 120 * 0.25 + 1, 0, G, false)).toBe('peek');
  });

  it('settles slow drags from half to open, half, or peek', () => {
    expect(resolveSnap('half', HALF_AT * 0.75 - 1, 0, G)).toBe('open');
    expect(resolveSnap('half', HALF_AT * 0.75 + 1, 0, G)).toBe('half');
    expect(resolveSnap('half', HALF_AT + (PEEK_AT - HALF_AT) * 0.25 - 1, 0, G)).toBe('half');
    expect(resolveSnap('half', HALF_AT + (PEEK_AT - HALF_AT) * 0.25 + 1, 0, G)).toBe('peek');
  });

  it('settles slow drags from peek to open, half, peek, or closed', () => {
    expect(resolveSnap('peek', HALF_AT * 0.5 - 1, 0, G)).toBe('open');
    expect(resolveSnap('peek', PEEK_AT - (PEEK_AT - HALF_AT) * 0.25 - 1, 0, G)).toBe('half');
    expect(resolveSnap('peek', PEEK_AT - (PEEK_AT - HALF_AT) * 0.25 + 1, 0, G)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT + 120 * 0.25 - 1, 0, G, true)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT + 120 * 0.25 + 1, 0, G, true)).toBe('closed');
    expect(resolveSnap('peek', PEEK_AT + 120 * 0.25 + 1, 0, G, false)).toBe('peek');
  });
});
