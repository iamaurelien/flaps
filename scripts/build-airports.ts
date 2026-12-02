import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import type { AirportRow } from '../src/server/airports.ts';
import { haversineKm } from '../src/shared/geo.ts';

// Manual data generation for src/server/data/airports.json. Never run in CI nor at runtime.
//   node scripts/build-airports.ts              # downloads into .cache/airports/ (gitignored)
//   node scripts/build-airports.ts --from dir   # offline, reads airports.csv + cities15000.zip from dir

const AIRPORTS_URL = 'https://ourairports.com/data/airports.csv';
const CITIES_URL = 'https://download.geonames.org/export/dump/cities15000.zip';
const CACHE_DIR = resolve('.cache/airports');
const OUT_PATH = resolve('src/server/data/airports.json');
const OVERRIDES_PATH = resolve('scripts/airports-overrides.json');
const MAX_CITY_DISTANCE_KM = 150;

const TYPE_RANK: Record<string, number> = { large_airport: 0, medium_airport: 1, small_airport: 2 };

interface Source {
  url: string;
  file: string;
  license: string;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Minimal single-entry zip reader (stored or deflate), enough for GeoNames dumps. */
export function readFirstZipEntry(zip: Buffer): Buffer {
  if (zip.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip local file header');
  const method = zip.readUInt16LE(8);
  const compressedSize = zip.readUInt32LE(18);
  const start = 30 + zip.readUInt16LE(26) + zip.readUInt16LE(28);
  const data = compressedSize > 0 ? zip.subarray(start, start + compressedSize) : zip.subarray(start);
  if (method === 0) return data;
  if (method === 8) return inflateRawSync(data);
  throw new Error(`unsupported zip compression method ${method}`);
}

async function ensureDownloaded(dir: string, source: Source): Promise<string> {
  const path = join(dir, source.file);
  if (!existsSync(path)) {
    mkdirSync(dir, { recursive: true });
    const res = await fetch(source.url);
    if (!res.ok) throw new Error(`${source.url}: HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  }
  return path;
}

interface City {
  lat: number;
  lon: number;
  tz: string;
}

export function buildCitiesByText(text: string): Map<string, City[]> {
  const byCountry = new Map<string, City[]>();
  for (const line of text.split('\n')) {
    const cols = line.split('\t');
    const country = cols[8];
    const tz = cols[17];
    if (!country || !tz) continue;
    const list = byCountry.get(country) ?? [];
    list.push({ lat: Number(cols[4]), lon: Number(cols[5]), tz });
    byCountry.set(country, list);
  }
  return byCountry;
}

function nearestCity(lat: number, lon: number, cities: readonly City[]): { tz: string; distanceKm: number } | null {
  let best: { tz: string; distanceKm: number } | null = null;
  for (const city of cities) {
    const distanceKm = haversineKm(lat, lon, city.lat, city.lon);
    if (!best || distanceKm < best.distanceKm) best = { tz: city.tz, distanceKm };
  }
  return best;
}

export function buildAirportRows(airportsCsv: string, citiesByText: string, overrides: Record<string, string>) {
  const table = parseCsv(airportsCsv);
  const header = table[0] ?? [];
  const col = (name: string): number => header.indexOf(name);
  const idx = {
    type: col('type'),
    name: col('name'),
    lat: col('latitude_deg'),
    lon: col('longitude_deg'),
    country: col('iso_country'),
    city: col('municipality'),
    scheduled: col('scheduled_service'),
    icao: col('gps_code'),
    iata: col('iata_code'),
  };
  const cities = buildCitiesByText(citiesByText);
  const picked = new Map<string, { rank: number; row: string[] }>();
  for (const row of table.slice(1)) {
    if (!Object.hasOwn(TYPE_RANK, row[idx.type] ?? '')) continue;
    if (row[idx.scheduled] !== 'yes') continue;
    const iata = row[idx.iata] ?? '';
    if (!/^[A-Z]{3}$/.test(iata)) continue;
    const rank = TYPE_RANK[row[idx.type] ?? ''] ?? 9;
    const prev = picked.get(iata);
    if (!prev || rank < prev.rank) picked.set(iata, { rank, row });
  }

  const rows: AirportRow[] = [];
  const far: string[] = [];
  const missing: string[] = [];
  for (const iata of [...picked.keys()].sort()) {
    const row = picked.get(iata)?.row ?? [];
    const lat = Number(row[idx.lat]);
    const lon = Number(row[idx.lon]);
    const country = row[idx.country] ?? '';
    const near = nearestCity(lat, lon, cities.get(country) ?? []);
    if (near && near.distanceKm > MAX_CITY_DISTANCE_KM) far.push(`${iata} (${Math.round(near.distanceKm)} km)`);
    const tz = overrides[iata] ?? near?.tz;
    if (!tz) {
      missing.push(iata);
      continue;
    }
    const icao = row[idx.icao] ?? '';
    rows.push([
      iata,
      /^[A-Z]{4}$/.test(icao) ? icao : '',
      row[idx.name] ?? '',
      row[idx.city] ?? '',
      country,
      Math.round(lat * 10_000) / 10_000,
      Math.round(lon * 10_000) / 10_000,
      tz,
    ] as AirportRow);
  }
  return { rows, far, missing };
}

function serialize(out: Record<string, unknown>): string {
  const { rows, ...head } = out as { rows: unknown[][] } & Record<string, unknown>;
  return `${JSON.stringify(head, null, 2).slice(0, -2)},
  "rows": [
${rows.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}
  ]
}
`;
}

async function main(): Promise<void> {
  const fromIdx = process.argv.indexOf('--from');
  const dir = fromIdx === -1 ? CACHE_DIR : resolve(process.argv[fromIdx + 1] ?? CACHE_DIR);
  const sources: Source[] = [
    { url: AIRPORTS_URL, file: 'airports.csv', license: 'Public domain (OurAirports)' },
    { url: CITIES_URL, file: 'cities15000.zip', license: 'CC-BY-4.0 (GeoNames)' },
  ];
  const paths =
    fromIdx === -1
      ? await Promise.all(sources.map((s) => ensureDownloaded(dir, s)))
      : sources.map((s) => join(dir, s.file));
  const bytes = paths.map((p) => readFileSync(p));
  const overrides = JSON.parse(readFileSync(OVERRIDES_PATH, 'utf8')) as Record<string, string>;
  const { rows, far, missing } = buildAirportRows(
    bytes[0]?.toString('utf8') ?? '',
    readFirstZipEntry(bytes[1] ?? Buffer.alloc(0)).toString('utf8'),
    overrides,
  );
  if (missing.length > 0) throw new Error(`no timezone for: ${missing.join(', ')} (add them to ${OVERRIDES_PATH})`);
  if (far.length > 0) console.warn(`city > ${MAX_CITY_DISTANCE_KM} km (review): ${far.join(', ')}`);

  const out = {
    v: 1,
    generatedAt: new Date().toISOString(),
    sources: sources.map((s, i) => ({
      url: s.url,
      sha256: createHash('sha256')
        .update(bytes[i] ?? '')
        .digest('hex'),
      license: s.license,
    })),
    fields: ['iata', 'icao', 'name', 'city', 'country', 'lat', 'lon', 'tz'],
    rows,
  };
  writeFileSync(OUT_PATH, serialize(out));
  const sizeKb = Math.round(readFileSync(OUT_PATH).length / 1024);
  console.log(`${rows.length} airports -> ${OUT_PATH} (${sizeKb} KB)`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain)
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
