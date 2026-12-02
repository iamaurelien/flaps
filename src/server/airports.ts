import { readFileSync } from 'node:fs';
import type { AirportRef } from '../shared/flights.ts';

export type AirportRow = [string, string, string, string, string, number, number, string];

interface AirportsFile {
  v: number;
  fields: string[];
  rows: AirportRow[];
}

const FIELDS = ['iata', 'icao', 'name', 'city', 'country', 'lat', 'lon', 'tz'] as const;

const normalize = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

interface Entry {
  ref: AirportRef;
  iata: string;
  icao: string;
  city: string;
  name: string;
}

export class AirportIndex {
  readonly #byIata = new Map<string, AirportRef>();
  readonly #byIcao = new Map<string, AirportRef>();
  readonly #entries: Entry[] = [];

  constructor(rows: readonly AirportRow[]) {
    for (const row of rows) {
      const ref: AirportRef = {
        iata: row[0],
        icao: row[1],
        name: row[2],
        city: row[3],
        country: row[4],
        lat: row[5],
        lon: row[6],
        tz: row[7],
      };
      this.#byIata.set(ref.iata, ref);
      if (ref.icao) this.#byIcao.set(ref.icao, ref);
      this.#entries.push({
        ref,
        iata: ref.iata.toLowerCase(),
        icao: ref.icao.toLowerCase(),
        city: normalize(ref.city),
        name: normalize(ref.name),
      });
    }
  }

  get(iata: string): AirportRef | null {
    return this.#byIata.get(iata) ?? null;
  }

  getByIcao(icao: string): AirportRef | null {
    return this.#byIcao.get(icao) ?? null;
  }

  all(): readonly AirportRef[] {
    return this.#entries.map((e) => e.ref);
  }

  /** IATA exact > ICAO exact > city prefix > name prefix > city > name > IATA prefix (diacritics ignored). */
  search(query: string): AirportRef[] {
    const q = normalize(query.trim());
    if (!q) return [];
    const scored: { score: number; ref: AirportRef }[] = [];
    for (const e of this.#entries) {
      const score = rank(e, q);
      if (score >= 0) scored.push({ score, ref: e.ref });
    }
    return scored
      .sort((a, b) => a.score - b.score)
      .slice(0, 10)
      .map((s) => s.ref);
  }
}

function rank(e: Entry, q: string): number {
  if (e.iata === q) return 0;
  if (e.icao === q) return 1;
  if (e.city.startsWith(q)) return 2;
  if (e.name.startsWith(q)) return 3;
  if (e.city.includes(q)) return 4;
  if (e.name.includes(q)) return 5;
  return e.iata.startsWith(q) ? 6 : -1;
}

let cached: AirportIndex | null = null;

/** Server only: the JSON is read once, like the migrations, and never bundled into the web app. */
export function loadAirports(): AirportIndex {
  if (!cached) {
    const file = JSON.parse(readFileSync(new URL('./data/airports.json', import.meta.url), 'utf8')) as AirportsFile;
    if (file.v !== 1 || file.fields.join() !== FIELDS.join()) {
      throw new Error('airports.json: unexpected schema');
    }
    cached = new AirportIndex(file.rows);
  }
  return cached;
}
