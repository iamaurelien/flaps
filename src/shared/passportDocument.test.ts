import { describe, expect, it } from 'vitest';
import { iso3, knownIso2Codes } from './countryCodes.ts';
import type { AirportRef, Flight } from './flights.ts';
import { computePassportStats } from './passport.ts';
import {
  buildMrz,
  buildPassportDocument,
  documentNumber,
  flagEmoji,
  flightsOfYear,
  homeCountry,
  issueDate,
  MRZ_LINE_LENGTH,
  mrzName,
  neighbourYear,
  ownerName,
  resolveYear,
  visitedCountries,
} from './passportDocument.ts';

const ap = (iata: string, country: string, lat: number, lon: number): AirportRef => ({
  iata,
  icao: iata,
  name: iata,
  city: iata,
  country,
  lat,
  lon,
  tz: 'UTC',
});
const unknown = (iata: string): AirportRef => ({ ...ap(iata, '', 0, 0) });
const MAD = ap('MAD', 'ES', 40.47, -3.56);
const CDG = ap('CDG', 'FR', 49.01, 2.55);
const JFK = ap('JFK', 'US', 40.64, -73.78);
const HND = ap('HND', 'JP', 35.55, 139.78);

function flight(overrides: Partial<Flight> & { id: string }): Flight {
  return {
    tripId: null,
    flightNumber: overrides.id,
    airline: { iata: 'AF', name: 'Air France' },
    flightDate: '2026-03-10',
    origin: MAD,
    destination: CDG,
    divertedTo: null,
    scheduledDeparture: '2026-03-10T08:00:00.000Z',
    scheduledArrival: '2026-03-10T10:00:00.000Z',
    actualDeparture: null,
    actualArrival: null,
    delayMinutes: 0,
    status: 'landed',
    source: 'fake',
    distanceKm: 1054,
    arrivalDayOffset: 0,
    live: null,
    ...overrides,
  };
}

const FLIGHTS: Flight[] = [
  flight({ id: 'A', origin: MAD, destination: CDG }),
  flight({
    id: 'B',
    origin: MAD,
    destination: JFK,
    flightDate: '2026-05-02',
    scheduledDeparture: '2026-05-02T09:00:00.000Z',
    scheduledArrival: '2026-05-02T17:00:00.000Z',
  }),
  flight({
    id: 'C',
    origin: CDG,
    destination: HND,
    flightDate: '2026-07-01',
    scheduledDeparture: '2026-07-01T09:00:00.000Z',
    scheduledArrival: '2026-07-01T21:00:00.000Z',
  }),
  flight({
    id: 'OLD',
    flightDate: '2025-12-24',
    origin: JFK,
    destination: MAD,
    scheduledDeparture: '2025-12-24T09:00:00.000Z',
    scheduledArrival: '2025-12-24T17:00:00.000Z',
  }),
  flight({ id: 'X', status: 'cancelled', destination: HND }),
  flight({ id: 'S', status: 'scheduled', flightDate: '2026-12-30' }),
  flight({ id: 'U', destination: unknown('ZZZ'), flightDate: '2026-08-01' }),
];

describe('flagEmoji', () => {
  it('calcule le drapeau depuis le code ISO2 (indicateurs régionaux)', () => {
    expect(flagEmoji('FR')).toBe('\u{1F1EB}\u{1F1F7}');
    expect(flagEmoji('es')).toBe('\u{1F1EA}\u{1F1F8}');
    expect([...(flagEmoji('JP') ?? '')].map((c) => c.codePointAt(0))).toEqual([0x1f1ef, 0x1f1f5]);
  });
  it('refuse les codes invalides', () => {
    for (const bad of ['', 'F', 'FRA', '12', 'É1']) expect(flagEmoji(bad)).toBeNull();
  });
});

describe('iso3', () => {
  it('traduit les codes courants, XXX si inconnu', () => {
    expect([iso3('ES'), iso3('fr'), iso3('US'), iso3('JP'), iso3('GB')]).toEqual(['ESP', 'FRA', 'USA', 'JPN', 'GBR']);
    expect(iso3('ZZ')).toBe('XXX');
    expect(iso3('')).toBe('XXX');
  });
  it('est injectif et en trois lettres majuscules', () => {
    const all = knownIso2Codes().map(iso3);
    expect(new Set(all).size).toBe(all.length);
    for (const code of all) expect(code).toMatch(/^[A-Z]{3}$/);
  });
});

describe('années', () => {
  const years = [2026, 2025, 2023];
  it('resolveYear garde l’année choisie si elle existe, sinon la plus récente, sinon le repli', () => {
    expect(resolveYear(years, 2025, 2030)).toBe(2025);
    expect(resolveYear(years, 2024, 2030)).toBe(2026);
    expect(resolveYear(years, null, 2030)).toBe(2026);
    expect(resolveYear([], null, 2030)).toBe(2030);
  });
  it('resolveYear : « la plus récente » même si la liste n’est pas triée (non-régression : renvoyait years[0])', () => {
    expect(resolveYear([2023, 2026, 2025], null, 2030)).toBe(2026);
    expect(resolveYear([2023, 2026, 2025], 2024, 2030)).toBe(2026);
    expect(resolveYear([2023, 2026, 2025], 2023, 2030)).toBe(2023);
  });
  it('neighbourYear : prev = plus ancienne, next = plus récente (non-régression : les flèches étaient inversées)', () => {
    expect(neighbourYear(years, 2026, 'prev')).toBe(2025);
    expect(neighbourYear(years, 2025, 'prev')).toBe(2023);
    expect(neighbourYear(years, 2023, 'prev')).toBeNull();
    expect(neighbourYear(years, 2023, 'next')).toBe(2025);
    expect(neighbourYear(years, 2026, 'next')).toBeNull();
    expect(neighbourYear(years, 1999, 'next')).toBeNull();
  });
  it('flightsOfYear garde tous les statuts de l’année de départ', () => {
    expect(
      flightsOfYear(FLIGHTS, 2026)
        .map((f) => f.id)
        .sort(),
    ).toEqual(['A', 'B', 'C', 'S', 'U', 'X']);
    expect(flightsOfYear(FLIGHTS, 2025).map((f) => f.id)).toEqual(['OLD']);
  });
});

describe('pays, domicile, émission', () => {
  it('visitedCountries : effectués et localisés seulement, ordre de première visite, sans doublon', () => {
    expect(visitedCountries(FLIGHTS, 2026)).toEqual(['ES', 'FR', 'US', 'JP']);
    expect(visitedCountries(FLIGHTS, 2025)).toEqual(['US', 'ES']);
    expect(visitedCountries(FLIGHTS, 2000)).toEqual([]);
  });
  it('homeCountry : pays de départ le plus fréquent, premier en cas d’égalité, null sans vol', () => {
    expect(homeCountry(FLIGHTS, 2026)).toBe('ES');
    expect(homeCountry(FLIGHTS, 2025)).toBe('US');
    expect(homeCountry(FLIGHTS, 2000)).toBeNull();
  });
  it('issueDate : jour local du premier vol effectué de l’année', () => {
    expect(issueDate(FLIGHTS, 2026)).toBe('2026-03-10');
    expect(issueDate(FLIGHTS, 2000)).toBeNull();
  });
  it('issueDate : jour LOCAL du départ, pas le jour UTC (non-régression : 31 déc. 2025 pour un vol du 1er janv. 2026 à UTC+14)', () => {
    const KIRITIMATI = { ...ap('CXI', 'KI', 1.99, -157.35), tz: 'Pacific/Kiritimati' }; // UTC+14
    const flights = [
      flight({
        id: 'NY',
        origin: KIRITIMATI,
        destination: ap('HNL', 'US', 21.32, -157.92),
        flightDate: '2026-01-01', // départ local 00:30 le 1er janvier
        scheduledDeparture: '2025-12-31T10:30:00.000Z', // = 2026-01-01 00:30 à UTC+14
        scheduledArrival: '2025-12-31T14:30:00.000Z',
      }),
    ];
    expect(issueDate(flights, 2026)).toBe('2026-01-01');
    expect(issueDate(flights, 2025)).toBeNull();
    const doc = buildPassportDocument(flights, 2026, { displayName: 'Ana García', seed: 'u', fallbackName: 'V' });
    expect(doc.year).toBe(2026);
    expect(doc.issued).toBe('2026-01-01');
    expect(doc.mrz[1]).toContain('<2026<260101<');
    expect(doc.mrz[1]).not.toContain('251231');
  });
});

describe('identité décorative', () => {
  it('ownerName : nom saisi, repli « Voyageur » si vide ou nom par défaut du serveur', () => {
    expect(ownerName('  Ana   García ', 'Voyageur')).toBe('Ana García');
    expect(ownerName('', 'Voyageur')).toBe('Voyageur');
    expect(ownerName(undefined, 'Voyageur')).toBe('Voyageur');
    expect(ownerName('Owner', 'Voyageur')).toBe('Voyageur');
  });
  it('documentNumber : 9 caractères A-Z0-9, stable d’un appel à l’autre, différent selon la graine', () => {
    const n = documentNumber('user-1');
    expect(n).toMatch(/^FL[A-Z0-9]{7}$/);
    expect(documentNumber('user-1')).toBe(n);
    expect(documentNumber('user-2')).not.toBe(n);
    expect(documentNumber('')).toMatch(/^FL[A-Z0-9]{7}$/);
  });
  it('mrzName : accents retirés, dernier mot = nom', () => {
    expect(mrzName('Ana García-López')).toEqual({ surname: 'LOPEZ', given: 'ANA<GARCIA' });
    expect(mrzName('Pilote')).toEqual({ surname: 'PILOTE', given: '' });
    expect(mrzName('Søren Ærø')).toEqual({ surname: 'AERO', given: 'SOREN' });
    expect(mrzName('王 伟')).toEqual({ surname: '', given: '' });
  });
});

describe('buildMrz', () => {
  const base = {
    home: 'ES',
    countries: ['ES', 'FR', 'US', 'JP'],
    year: 2026,
    issued: '2026-03-10',
    docNumber: 'FLAB12CD3',
  };

  it('produit deux lignes de 44 caractères A-Z0-9<', () => {
    const lines = buildMrz({ ...base, name: 'Ana García' });
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toHaveLength(MRZ_LINE_LENGTH);
      expect(line).toMatch(/^[A-Z0-9<]+$/);
    }
  });

  it('ligne 1 : P<, code pays alpha-3 du domicile, NOM<<PRENOM, remplissage', () => {
    const [l1] = buildMrz({ ...base, name: 'Ana García' });
    expect(l1).toBe(`P<ESPGARCIA<<ANA${'<'.repeat(MRZ_LINE_LENGTH - 'P<ESPGARCIA<<ANA'.length)}`);
  });

  it('ligne 2 : numéro décoratif, année, date d’émission, pays alpha-3', () => {
    const [, l2] = buildMrz({ ...base, name: 'Ana García' });
    expect(l2.startsWith('FLAB12CD3<2026<260310<ESP<FRA<USA<JPN<')).toBe(true);
  });

  it('domicile inconnu : XXX ; sans date : remplissage', () => {
    const [l1, l2] = buildMrz({ ...base, name: 'Pilote', home: null, countries: [], issued: null });
    expect(l1.startsWith('P<XXXPILOTE<<')).toBe(true);
    expect(l2.startsWith('FLAB12CD3<2026<<<<<<<')).toBe(true);
  });

  it('tronque proprement un nom trop long : prénoms entiers retirés d’abord, 44 caractères exactement', () => {
    const [l1] = buildMrz({ ...base, name: 'Alexandrina Maximiliana Bartholomea Wolfeschlegelsteinhausenbergerdorff' });
    expect(l1).toHaveLength(MRZ_LINE_LENGTH);
    expect(l1.startsWith('P<ESPWOLFESCHLEGELSTEINHAUSENBERGERDORFF')).toBe(true);
    expect(l1).not.toContain('ALEXANDRINA');
    const [short] = buildMrz({ ...base, name: 'Alexandrina Maximiliana Dupont' });
    expect(short.startsWith('P<ESPDUPONT<<ALEXANDRINA<MAXIMILIANA')).toBe(true);
  });

  it('coupe un nom unique géant sans dépasser 44 caractères', () => {
    const [l1] = buildMrz({ ...base, name: 'A'.repeat(80) });
    expect(l1).toBe(`P<ESP${'A'.repeat(39)}`);
  });

  it('n’omet que des pays entiers quand la ligne 2 est pleine, jamais un code coupé', () => {
    const countries = ['ES', 'FR', 'US', 'JP', 'DE', 'IT', 'GB', 'CH', 'NL', 'PT'];
    const [, l2] = buildMrz({ ...base, name: 'Ana', countries });
    expect(l2).toHaveLength(MRZ_LINE_LENGTH);
    const codes = l2.slice('FLAB12CD3<2026<260310<'.length).split('<').filter(Boolean);
    expect(codes.length).toBeLessThan(countries.length);
    for (const c of codes) expect(c).toHaveLength(3);
  });

  it('est déterministe et ne ressemble pas à une MRZ valide (aucun chiffre de contrôle)', () => {
    const a = buildMrz({ ...base, name: 'Ana García' });
    expect(buildMrz({ ...base, name: 'Ana García' })).toEqual(a);
    expect(a[1].startsWith('FL')).toBe(true); // numéro décoratif préfixé FL, jamais un vrai numéro
  });
});

describe('buildPassportDocument', () => {
  const identity = { displayName: 'Ana García', seed: 'user-1', fallbackName: 'Voyageur' };

  it('assemble les stats de l’année (vols effectués seuls), la carte, les pays et la MRZ', () => {
    const doc = buildPassportDocument(FLIGHTS, 2026, identity);
    expect(doc.stats.flightCount).toBe(3);
    expect(doc.stats.cancelledCount).toBe(1);
    expect(doc.stats.unlocalizedCount).toBe(1);
    expect(doc.stats.countries).toEqual(['ES', 'FR', 'JP', 'US']);
    expect(doc.map.flightCount).toBe(3);
    expect(doc.map.airports.map((a) => a.iata)).toEqual(['CDG', 'HND', 'JFK', 'MAD']);
    expect(doc.countries).toEqual(['ES', 'FR', 'US', 'JP']);
    expect(doc.home).toBe('ES');
    expect(doc.mrz[0].startsWith('P<ESPGARCIA<<ANA')).toBe(true);
    expect(doc.docNumber).toBe(documentNumber('user-1'));
    expect(doc.name).toBe('Ana García');
  });

  it('isole les années : 2025 ne compte que son vol', () => {
    const doc = buildPassportDocument(FLIGHTS, 2025, identity);
    expect(doc.stats.flightCount).toBe(1);
    expect(doc.countries).toEqual(['US', 'ES']);
    expect(doc.home).toBe('US');
  });

  it('année vide : pas de pays, domicile inconnu, MRZ valide quand même', () => {
    const doc = buildPassportDocument(FLIGHTS, 2000, { ...identity, displayName: '' });
    expect(doc.name).toBe('Voyageur');
    expect(doc.home).toBeNull();
    expect(doc.mrz[0].startsWith('P<XXXVOYAGEUR<<')).toBe(true);
    expect(doc.mrz[1]).toHaveLength(MRZ_LINE_LENGTH);
  });

  it('numéro de document stable d’une année à l’autre (propre à la personne)', () => {
    expect(buildPassportDocument(FLIGHTS, 2026, identity).docNumber).toBe(
      buildPassportDocument(FLIGHTS, 2025, identity).docNumber,
    );
  });
});

describe('années proposées (stats.years)', () => {
  const withOddYears: Flight[] = [
    ...FLIGHTS,
    flight({ id: 'C24', status: 'cancelled', flightDate: '2024-02-02' }),
    flight({ id: 'F27', status: 'scheduled', flightDate: '2027-01-05' }),
  ];

  it('inclut une année qui ne compte qu’un vol annulé, sans toucher aux totaux (non-régression : note inatteignable)', () => {
    const base = computePassportStats(FLIGHTS);
    const stats = computePassportStats(withOddYears);
    expect(stats.years).toEqual([2026, 2025, 2024]);
    expect(stats.flownYears).toEqual([2026, 2025]);
    expect(stats.flightCount).toBe(base.flightCount);
    expect(stats.totalKm).toBe(base.totalKm);
    expect(stats.flightMs).toBe(base.flightMs);
    expect(stats.countries).toEqual(base.countries);
    expect(stats.cancelledCount).toBe(base.cancelledCount + 1);
  });

  it('un vol seulement programmé n’ouvre pas d’année ; un vol en cours si', () => {
    expect(computePassportStats([flight({ id: 'F', status: 'scheduled', flightDate: '2027-01-05' })]).years).toEqual(
      [],
    );
    expect(computePassportStats([flight({ id: 'ACT', status: 'active', flightDate: '2028-03-01' })]).years).toEqual([
      2028,
    ]);
  });

  it('le document de cette année affiche la note « annulé » avec des totaux à zéro', () => {
    const doc = buildPassportDocument(withOddYears, 2024, { displayName: 'Ana', seed: 'u', fallbackName: 'V' });
    expect(doc.stats.cancelledCount).toBe(1);
    expect(doc.stats.flightCount).toBe(0);
    expect(doc.map.flightCount).toBe(0);
    expect(doc.countries).toEqual([]);
    expect(doc.issued).toBeNull();
    expect(doc.mrz[0]).toHaveLength(MRZ_LINE_LENGTH);
  });
});
