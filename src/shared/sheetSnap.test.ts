import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { clampOffset, resolveSnap, type SheetGeometry, snapOffset } from './sheetSnap.ts';

const G: SheetGeometry = { openHeight: 500, peekHeight: 136 };
const PEEK_AT = 364;

describe('snapOffset / clampOffset', () => {
  it('maps snaps to translateY offsets', () => {
    assert.equal(snapOffset('open', G), 0);
    assert.equal(snapOffset('peek', G), PEEK_AT);
    assert.equal(snapOffset('closed', G), 500);
  });
  it('clamps between open and closed', () => {
    assert.equal(clampOffset(-20, G), 0);
    assert.equal(clampOffset(200, G), 200);
    assert.equal(clampOffset(900, G), 500);
  });
});

describe('resolveSnap', () => {
  it('flicks one step on speed > 0.4 px/ms, whatever the distance', () => {
    assert.equal(resolveSnap('open', 5, 0.41, G), 'peek');
    assert.equal(resolveSnap('peek', PEEK_AT + 5, 0.41, G), 'closed');
    assert.equal(resolveSnap('peek', PEEK_AT - 5, -0.41, G), 'open');
    assert.equal(resolveSnap('open', 0, -0.9, G), 'open');
  });
  it('ignores speeds at or below 0.4 px/ms and falls back to distance', () => {
    assert.equal(resolveSnap('open', 10, 0.4, G), 'open');
    assert.equal(resolveSnap('peek', PEEK_AT - 10, -0.4, G), 'peek');
  });
  it('moves from open to peek past 25 % of the travel', () => {
    assert.equal(resolveSnap('open', PEEK_AT * 0.25 - 1, 0, G), 'open');
    assert.equal(resolveSnap('open', PEEK_AT * 0.25 + 1, 0, G), 'peek');
  });
  it('moves from peek to open past 25 % of the travel', () => {
    assert.equal(resolveSnap('peek', PEEK_AT * 0.75 + 1, 0, G), 'peek');
    assert.equal(resolveSnap('peek', PEEK_AT * 0.75 - 1, 0, G), 'open');
  });
  it('closes when dragged below the preview by 25 % of its height', () => {
    assert.equal(resolveSnap('peek', PEEK_AT + 136 * 0.25 - 1, 0, G), 'peek');
    assert.equal(resolveSnap('peek', PEEK_AT + 136 * 0.25 + 1, 0, G), 'closed');
    assert.equal(resolveSnap('open', 480, 0, G), 'closed');
  });
});
