import { describe, expect, it } from 'vitest';
import { atmosphereOpacityForRadius } from './atmosphere.ts';

describe('atmosphereOpacityForRadius', () => {
  it('keeps full atmosphere strength at planetary overview scales', () => {
    expect(atmosphereOpacityForRadius(195, 844)).toBe(1);
    expect(atmosphereOpacityForRadius(370, 844)).toBe(1);
    expect(atmosphereOpacityForRadius(560, 1280)).toBe(1);
  });

  it('fades smoothly to 0 when zoomed closely into a flat local view', () => {
    const mid = atmosphereOpacityForRadius(844 * 0.95, 844);
    expect(mid).toBeGreaterThan(0.4);
    expect(mid).toBeLessThan(0.7);
    expect(atmosphereOpacityForRadius(844 * 1.2, 844)).toBe(0);
    expect(atmosphereOpacityForRadius(844 * 2, 844)).toBe(0);
  });
});
