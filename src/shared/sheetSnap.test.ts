import { describe, expect, it } from 'vitest';
import { clampOffset, resolveSnap, type SheetGeometry, snapOffset } from './sheetSnap.ts';

const G: SheetGeometry = { openHeight: 500, peekHeight: 136 };
const PEEK_AT = 364;

describe('snapOffset / clampOffset', () => {
  it('maps snaps to translateY offsets', () => {
    expect(snapOffset('open', G)).toBe(0);
    expect(snapOffset('peek', G)).toBe(PEEK_AT);
    expect(snapOffset('closed', G)).toBe(500);
  });
  it('clamps between open and closed', () => {
    expect(clampOffset(-20, G)).toBe(0);
    expect(clampOffset(200, G)).toBe(200);
    expect(clampOffset(900, G)).toBe(500);
  });
});

describe('resolveSnap', () => {
  it('flicks one step on speed > 0.4 px/ms, whatever the distance', () => {
    expect(resolveSnap('open', 5, 0.41, G)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT + 5, 0.41, G)).toBe('closed');
    expect(resolveSnap('peek', PEEK_AT - 5, -0.41, G)).toBe('open');
    expect(resolveSnap('open', 0, -0.9, G)).toBe('open');
  });
  it('ignores speeds at or below 0.4 px/ms and falls back to distance', () => {
    expect(resolveSnap('open', 10, 0.4, G)).toBe('open');
    expect(resolveSnap('peek', PEEK_AT - 10, -0.4, G)).toBe('peek');
  });
  it('moves from open to peek past 25 % of the travel', () => {
    expect(resolveSnap('open', PEEK_AT * 0.25 - 1, 0, G)).toBe('open');
    expect(resolveSnap('open', PEEK_AT * 0.25 + 1, 0, G)).toBe('peek');
  });
  it('moves from peek to open past 25 % of the travel', () => {
    expect(resolveSnap('peek', PEEK_AT * 0.75 + 1, 0, G)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT * 0.75 - 1, 0, G)).toBe('open');
  });
  it('closes when dragged below the preview by 25 % of its height', () => {
    expect(resolveSnap('peek', PEEK_AT + 136 * 0.25 - 1, 0, G)).toBe('peek');
    expect(resolveSnap('peek', PEEK_AT + 136 * 0.25 + 1, 0, G)).toBe('closed');
    expect(resolveSnap('open', 480, 0, G)).toBe('closed');
  });
});
