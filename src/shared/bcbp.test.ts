import { describe, expect, it } from 'vitest';
import { BCBP_MAX_LENGTH, type BoardingPass, parseBcbp, resolveFlightDate } from './bcbp.ts';

const NOW = Date.UTC(2026, 5, 15, 12);
const NOMINAL = 'M1DUPONT/JEAN MR      EABC123 CDGJFKAF 0834 166Y012A0042 100';
const SIGNATURE =
  'QkNCUFNFQ1VSSVRZREFUQUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9wcXJzdHV2d3h5ejAxMjM0NTY3ODk';

// Layout (IATA Resolution 792): M, legs (1), name (20), e-ticket (1), then per leg: PNR (7), from (3),
// to (3), carrier (3), flight (5), Julian day (3), compartment (1), seat (4), sequence (5), status (1),
// variable field size (2, hex). Everything after position 60 is skipped.
const FIXTURES: ReadonlyArray<{
  name: string;
  raw: string;
  now?: number;
  pass: BoardingPass;
}> = [
  {
    name: 'a nominal Air France pass with conditional items and a signature',
    raw:
      'M1DUPONT/JEAN MR      EABC123 CDGJFKAF 0834 166Y012A0042 148>6180WW6166BAF 00123456780002A0571234567890 1AF AF 1234567890123    20KY^164' +
      SIGNATURE,
    pass: {
      passengerName: 'DUPONT/JEAN MR',
      pnr: 'ABC123',
      from: 'CDG',
      to: 'JFK',
      carrier: 'AF',
      flightNumber: '0834',
      dayOfYear: 166,
      date: '2026-06-15',
      compartment: 'Y',
      seat: '012A',
      status: '1',
      legCount: 1,
    },
  },
  {
    name: 'a two-leg pass: only the first leg is kept and legCount signals the second',
    raw: 'M2MUELLER/ANNA MS     EABC123 CDGFRAAF 0834 166Y012A0042 14D>6180WW6166BAF 00123456780002A0571234567890 1AF AF 1234567890123    20KYLX58ZDEF456 FRAMUCLH 3664 166C012C0002 12E2A0571234567890 1AF AF 1234567890123    20KYWQ',
    pass: {
      passengerName: 'MUELLER/ANNA MS',
      pnr: 'ABC123',
      from: 'CDG',
      to: 'FRA',
      carrier: 'AF',
      flightNumber: '0834',
      dayOfYear: 166,
      date: '2026-06-15',
      compartment: 'Y',
      seat: '012A',
      status: '1',
      legCount: 2,
    },
  },
  {
    name: 'a pass without optional fields (size 00, exactly 60 characters)',
    raw: 'M1MARTIN/CLAIRE       EXYZ789 ORYBCNU2 1234 172Y014C0001 200',
    pass: {
      passengerName: 'MARTIN/CLAIRE',
      pnr: 'XYZ789',
      from: 'ORY',
      to: 'BCN',
      carrier: 'U2',
      flightNumber: '1234',
      dayOfYear: 172,
      date: '2026-06-21',
      compartment: 'Y',
      seat: '014C',
      status: '2',
      legCount: 1,
    },
  },
  {
    name: 'a 7-character PNR, a blank seat (standby) and a passenger not checked in',
    raw: 'M1BERNARD/PAUL MR     EFGHJKL7LYSLHRBA 0723 200M    0090 00F>60B0WW6199BBA ',
    pass: {
      passengerName: 'BERNARD/PAUL MR',
      pnr: 'FGHJKL7',
      from: 'LYS',
      to: 'LHR',
      carrier: 'BA',
      flightNumber: '0723',
      dayOfYear: 200,
      date: '2026-07-19',
      compartment: 'M',
      seat: '',
      status: '0',
      legCount: 1,
    },
  },
  {
    name: 'lowercase manual input, an alphanumeric flight number, a trailing line break and spaces',
    raw: 'm1petit/marie         eabc123 cdgnceaf 123f 166y001a0042 100\n   ',
    pass: {
      passengerName: 'PETIT/MARIE',
      pnr: 'ABC123',
      from: 'CDG',
      to: 'NCE',
      carrier: 'AF',
      flightNumber: '123F',
      dayOfYear: 166,
      date: '2026-06-15',
      compartment: 'Y',
      seat: '001A',
      status: '1',
      legCount: 1,
    },
  },
  {
    name: 'an infant seat and a blank electronic ticket indicator',
    raw: 'M1DURAND/SOPHIE MME    QQWWEE NTEAMSKL 1234 300YINF 0100 100',
    pass: {
      passengerName: 'DURAND/SOPHIE MME',
      pnr: 'QQWWEE',
      from: 'NTE',
      to: 'AMS',
      carrier: 'KL',
      flightNumber: '1234',
      dayOfYear: 300,
      date: '2026-10-27',
      compartment: 'Y',
      seat: 'INF',
      status: '1',
      legCount: 1,
    },
  },
  {
    name: 'a name truncated to the 20-character field and a designator with a digit',
    raw: 'M1MCDONALD-MACARTHUR/AEZYXWVUTGVAAGPW6 1234 270W003F0789 100',
    pass: {
      passengerName: 'MCDONALD-MACARTHUR/A',
      pnr: 'ZYXWVUT',
      from: 'GVA',
      to: 'AGP',
      carrier: 'W6',
      flightNumber: '1234',
      dayOfYear: 270,
      date: '2026-09-27',
      compartment: 'W',
      seat: '003F',
      status: '1',
      legCount: 1,
    },
  },
  {
    name: 'a day-1 pass scanned on 31 December (year rollover)',
    raw: 'M1NOEL/PERE           EHOHOHO CDGLYSAF 0001 001Y001A0001 100',
    now: Date.UTC(2026, 11, 31, 12),
    pass: {
      passengerName: 'NOEL/PERE',
      pnr: 'HOHOHO',
      from: 'CDG',
      to: 'LYS',
      carrier: 'AF',
      flightNumber: '0001',
      dayOfYear: 1,
      date: '2027-01-01',
      compartment: 'Y',
      seat: '001A',
      status: '1',
      legCount: 1,
    },
  },
  {
    name: 'non-standard padding: right-justified PNR, designator and sequence',
    raw: 'M1ROSSI/VALENTINA     E  X1Y2ZMXPFCO AZ0834 166Y012A  042100',
    pass: {
      passengerName: 'ROSSI/VALENTINA',
      pnr: 'X1Y2Z',
      from: 'MXP',
      to: 'FCO',
      carrier: 'AZ',
      flightNumber: '0834',
      dayOfYear: 166,
      date: '2026-06-15',
      compartment: 'Y',
      seat: '012A',
      status: '1',
      legCount: 1,
    },
  },
];

describe('parseBcbp', () => {
  for (const fixture of FIXTURES) {
    it(`parses ${fixture.name}`, () => {
      expect(parseBcbp(fixture.raw, fixture.now ?? NOW)).toEqual({ ok: true, pass: fixture.pass });
    });
  }

  it('rejects a corrupted pass (day of year 367) with a typed error', () => {
    expect(parseBcbp('M1CORROMPU/ERREUR     EABC123 CDGJFKAF 0834 367Y012A0042 100', NOW)).toEqual({
      ok: false,
      error: { code: 'invalid', field: 'dayOfYear' },
    });
  });

  // Regression (review of PR #14): a global toUpperCase() turned `ß` into `SS`, shifted every fixed field by one
  // and accepted this 60-character pass as XCD→GJF on day 16. The review quoted it with 3 spaces lost after `MR`
  // (57 characters, already rejected as truncated); both spellings are pinned here.
  it.each([
    [
      'as reproduced (60 characters)',
      'M1STRAßE/HANS MR      EABC123XCDGJFKAF 0834 166Y012A0042 100',
      { code: 'format' },
    ],
    [
      'as quoted in the review (57 characters)',
      'M1STRAßE/HANS MR   EABC123XCDGJFKAF 0834 166Y012A0042 100',
      { code: 'truncated' },
    ],
  ])('rejects a non-ASCII name instead of shifting the fields, %s', (_name, raw, error) => {
    expect(parseBcbp(raw, NOW)).toEqual({ ok: false, error });
  });

  it('upper-cases ASCII letters only, so the length never changes', () => {
    const ligature = `${NOMINAL.slice(0, 2)}ﬁ${NOMINAL.slice(3)}`;
    expect(ligature).toHaveLength(60);
    expect(parseBcbp(ligature, NOW)).toEqual({ ok: false, error: { code: 'format' } });
  });

  it.each([
    ['empty input', '', { code: 'empty' }],
    ['whitespace only', ' \n ', { code: 'empty' }],
    ['not a BCBP', 'AF0834 CDGJFK 15JUN26 Y 012A ABC123', { code: 'format' }],
    ['truncated below 60 characters', NOMINAL.slice(0, 59), { code: 'truncated' }],
    ['leg count 5', NOMINAL.replace('M1', 'M5'), { code: 'invalid', field: 'legCount' }],
    ['leg count not numeric', NOMINAL.replace('M1', 'MX'), { code: 'invalid', field: 'legCount' }],
    ['origin is not IATA', NOMINAL.replace('CDG', 'CD1'), { code: 'invalid', field: 'from' }],
    ['destination is not IATA', NOMINAL.replace('JFK', 'JF1'), { code: 'invalid', field: 'to' }],
    ['day of year 000', NOMINAL.replace(' 166Y', ' 000Y'), { code: 'invalid', field: 'dayOfYear' }],
    ['day of year not numeric', NOMINAL.replace(' 166Y', ' ABCY'), { code: 'invalid', field: 'dayOfYear' }],
    ['variable size not hex', `${NOMINAL.slice(0, 58)}ZZ`, { code: 'invalid', field: 'variableSize' }],
    ['declared variable part missing (FF, nothing after)', `${NOMINAL.slice(0, 58)}FF`, { code: 'truncated' }],
    ['declared variable part one character short', `${NOMINAL.slice(0, 58)}05ABCD`, { code: 'truncated' }],
    ['day of year padded with a space', NOMINAL.replace(' 166Y', '  66Y'), { code: 'invalid', field: 'dayOfYear' }],
    ['day of year with a sign', NOMINAL.replace(' 166Y', ' +66Y'), { code: 'invalid', field: 'dayOfYear' }],
    ['leg count blank', NOMINAL.replace('M1', 'M '), { code: 'invalid', field: 'legCount' }],
    ['3-letter ICAO designator', NOMINAL.replace('AF 0834', 'AFR0834'), { code: 'invalid', field: 'carrier' }],
    ['designator without a letter', NOMINAL.replace('AF 0834', '12 0834'), { code: 'invalid', field: 'flightNumber' }],
    ['flight number not numeric', NOMINAL.replace('AF 0834', 'AF ABCD'), { code: 'invalid', field: 'flightNumber' }],
    ['input longer than the bound', NOMINAL.padEnd(BCBP_MAX_LENGTH + 1, 'X'), { code: 'tooLong' }],
    [
      'day 366 without a leap year candidate',
      NOMINAL.replace(' 166Y', ' 366Y'),
      { code: 'invalid', field: 'dayOfYear' },
    ],
  ])('rejects %s', (_name, raw, error) => {
    expect(parseBcbp(raw, NOW)).toEqual({ ok: false, error });
  });

  it('accepts a declared variable part that is exactly present, trailing spaces included', () => {
    const result = parseBcbp(`${NOMINAL.slice(0, 58)}05ABC  `, NOW);
    expect(result.ok).toBe(true);
  });

  it('accepts input at the length bound', () => {
    expect(parseBcbp(NOMINAL.padEnd(BCBP_MAX_LENGTH, ' '), NOW).ok).toBe(true);
  });

  it('defaults to the current time', () => {
    const result = parseBcbp(NOMINAL);
    expect(result.ok && result.pass.date).toBe(resolveFlightDate(166, Date.now()));
  });
});

describe('resolveFlightDate (year closest to the current date)', () => {
  it.each([
    ['31 December, day 1 → 1 January of the next year', 1, Date.UTC(2026, 11, 31, 12), '2027-01-01'],
    ['31 December 23:59 UTC, day 1 → the next day', 1, Date.UTC(2026, 11, 31, 23, 59), '2027-01-01'],
    ['1 January, day 365 → 31 December of the previous year', 365, Date.UTC(2027, 0, 1, 12), '2026-12-31'],
    ['1 January 2025, day 366 → 31 December 2024', 366, Date.UTC(2025, 0, 1, 12), '2024-12-31'],
    ['same year', 166, Date.UTC(2026, 5, 15, 12), '2026-06-15'],
    ['day 60 in a leap year', 60, Date.UTC(2024, 1, 29, 12), '2024-02-29'],
    ['day 60 before the leap day', 60, Date.UTC(2024, 0, 15), '2024-02-29'],
    ['day 60 after the leap day', 60, Date.UTC(2024, 3, 1), '2024-02-29'],
    ['day 60 far from a leap year → 1 March', 60, Date.UTC(2025, 0, 15), '2025-03-01'],
    ['day 366 inside a leap year', 366, Date.UTC(2024, 6, 1), '2024-12-31'],
    ['day 366 just after a leap year', 366, Date.UTC(2025, 0, 15), '2024-12-31'],
  ])('%s', (_name, dayOfYear, now, expected) => {
    expect(resolveFlightDate(dayOfYear, now)).toBe(expected);
  });

  it('returns null when none of the three candidate years has that day (century year)', () => {
    expect(resolveFlightDate(366, Date.UTC(2100, 5, 15))).toBeNull();
  });
});
