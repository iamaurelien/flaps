import { describe, expect, it } from 'vitest';
import { computeFlapSteps, FLAP_ALPHABET, normalizeFlapChar, normalizeFlapText } from './splitFlap.ts';

describe('normalizeFlapText', () => {
  it('normalizes diacritics, casing, and unknown symbols', () => {
    expect(normalizeFlapText('Réglages!', 10, 'left')).toBe('REGLAGES  ');
    expect(normalizeFlapText('Aéroport–CDG', 12, 'left')).toBe('AEROPORT CDG');
  });

  it('pads left or right and truncates to exact length', () => {
    expect(normalizeFlapText('42', 4, 'right')).toBe('  42');
    expect(normalizeFlapText('AF1234', 4, 'left')).toBe('AF12');
    expect(normalizeFlapText('CDG', 0, 'left')).toBe('');
  });

  it('normalizes single characters safely', () => {
    expect(normalizeFlapChar('é')).toBe('E');
    expect(normalizeFlapChar('')).toBe(' ');
    expect(normalizeFlapChar('@')).toBe(' ');
  });
});

describe('computeFlapSteps', () => {
  it('returns empty array when characters match', () => {
    expect(computeFlapSteps('A', 'A')).toEqual([]);
    expect(computeFlapSteps('é', 'E')).toEqual([]);
  });

  it('steps sequentially when distance is within maxSteps', () => {
    expect(computeFlapSteps('A', 'D', 6)).toEqual(['B', 'C', 'D']);
  });

  it('wraps around the end of the alphabet', () => {
    const last = FLAP_ALPHABET.charAt(FLAP_ALPHABET.length - 1);
    expect(computeFlapSteps(last, 'B', 6)).toEqual([' ', 'A', 'B']);
  });

  it('caps intermediate steps to maxSteps and ends on target', () => {
    const steps = computeFlapSteps('A', 'Z', 6);
    expect(steps).toHaveLength(6);
    expect(steps[steps.length - 1]).toBe('Z');
    expect(computeFlapSteps('A', 'Z', 1)).toEqual(['Z']);
  });
});
