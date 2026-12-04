import { iso3 } from './countryCodes.ts';
import type { Flight } from './flights.ts';
import { computePassportStats, flightEndPoint, flightsForYear, isLocatable, type PassportStats } from './passport.ts';
import { buildYearMap, type YearMap } from './passportMap.ts';

/**
 * Logique pure du « document » passeport : année affichée, pays/drapeaux, domicile, date d'émission,
 * numéro décoratif et bande MRZ décorative. Rien ici n'est un vrai identifiant de voyage : la MRZ n'est
 * pas conforme OACI (pas de chiffres de contrôle, pas de date de naissance) et ne se scanne pas.
 */

/** Longueur d'une ligne MRZ de passeport (format TD3). */
export const MRZ_LINE_LENGTH = 44;
const FILLER = '<';
/** Nom enregistré par défaut côté serveur quand aucun nom n'est saisi : traité comme « pas de nom ». */
const SERVER_DEFAULT_NAME = 'Owner';

// ── Années ────────────────────────────────────────────────────────────────────

/** Année demandée si elle existe dans la liste, sinon la plus récente (la liste n'a pas besoin d'être triée), sinon `fallback`. */
export function resolveYear(years: readonly number[], selected: number | null, fallback: number): number {
  if (selected !== null && years.includes(selected)) return selected;
  return years.length > 0 ? Math.max(...years) : fallback;
}

/** Année voisine dans la liste (triée par ordre décroissant) : `prev` = plus ancienne, `next` = plus récente ; `null` en bout de liste. */
export function neighbourYear(years: readonly number[], year: number, direction: 'prev' | 'next'): number | null {
  const sorted = [...years].sort((a, b) => b - a);
  const idx = sorted.indexOf(year);
  if (idx === -1) return null;
  return (direction === 'prev' ? sorted[idx + 1] : sorted[idx - 1]) ?? null;
}

/** Vols d'une année de départ, tous statuts (pour les notes « en cours / annulé / non localisé »). */
export function flightsOfYear(flights: readonly Flight[], year: number): Flight[] {
  const prefix = `${year}-`;
  return flights.filter((f) => f.flightDate.startsWith(prefix));
}

// ── Pays, drapeaux, domicile ──────────────────────────────────────────────────

/** Drapeau en emoji (deux indicateurs régionaux) d'un code ISO 3166-1 alpha-2 ; `null` si le code est invalide. */
export function flagEmoji(iso2: string): string | null {
  const code = iso2.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) return null;
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

/** Vols effectués et localisés d'une année, dans l'ordre chronologique. */
function localizedFlown(flights: readonly Flight[], year: number): Flight[] {
  return flightsForYear(flights, year).filter((f) => isLocatable(f.origin) && isLocatable(flightEndPoint(f)));
}

/** Pays visités dans l'année (origine puis arrivée de chaque vol), sans doublon, dans l'ordre de première visite. */
export function visitedCountries(flights: readonly Flight[], year: number): string[] {
  const seen = new Set<string>();
  for (const flight of localizedFlown(flights, year)) {
    seen.add(flight.origin.country);
    seen.add(flightEndPoint(flight).country);
  }
  return [...seen];
}

/** Domicile probable : pays de départ le plus fréquent de l'année (égalité : le premier visité) ; `null` sans vol. */
export function homeCountry(flights: readonly Flight[], year: number): string | null {
  const counts = new Map<string, number>();
  for (const flight of localizedFlown(flights, year)) {
    counts.set(flight.origin.country, (counts.get(flight.origin.country) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const [country, count] of counts) {
    if (count > bestCount) {
      best = country;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Date d'émission : jour LOCAL (AAAA-MM-JJ) du départ du premier vol effectué de l'année, c'est-à-dire sa
 * `flightDate`. Jamais le jour UTC du départ : un vol parti le 1er janvier 00 h 30 à UTC+14 est du 1er janvier
 * 2026 (comme l'année du document), pas du 31 décembre 2025. `null` sans vol.
 */
export function issueDate(flights: readonly Flight[], year: number): string | null {
  return localizedFlown(flights, year)[0]?.flightDate ?? null;
}

// ── Identité décorative ───────────────────────────────────────────────────────

/** Nom affichable : le nom saisi, sinon le repli localisé (« Voyageur »). Le nom par défaut du serveur compte pour absent. */
export function ownerName(displayName: string | null | undefined, fallback: string): string {
  const name = (displayName ?? '').trim().replace(/\s+/g, ' ');
  return name === '' || name === SERVER_DEFAULT_NAME ? fallback : name;
}

function fnv1a(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Numéro de document décoratif de 9 caractères (`FL` + 7 caractères A-Z0-9), dérivé du `seed` par hachage
 * FNV-1a : identique à chaque rendu, jamais aléatoire, sans lien avec un vrai numéro de passeport.
 */
export function documentNumber(seed: string): string {
  const a = fnv1a(seed, 0x811c9dc5);
  const b = fnv1a(`${seed}#`, a ^ 0x9e3779b9);
  const body = (a.toString(36) + b.toString(36)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `FL${body.padEnd(7, '0').slice(0, 7)}`;
}

const TRANSLIT: Record<string, string> = { ß: 'SS', Æ: 'AE', Œ: 'OE', Ø: 'O', Đ: 'D', Ð: 'D', Þ: 'TH', Ł: 'L' };

/** Passe en alphabet MRZ : majuscules sans accents, tout autre caractère devient un séparateur. */
function mrzWords(text: string): string[] {
  const upper = text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[ßÆŒØĐÐÞŁ]/g, (c) => TRANSLIT[c] ?? '');
  return upper.split(/[^A-Z]+/).filter(Boolean);
}

export interface MrzName {
  surname: string;
  given: string;
}

/** « Prénom Nom » → nom = dernier mot, prénoms = les autres ; un seul mot = nom seul. Vide si rien de translittérable. */
export function mrzName(name: string): MrzName {
  const words = mrzWords(name);
  const surname = words.pop() ?? '';
  return { surname, given: words.join(FILLER) };
}

export interface MrzInput {
  /** Nom affichable (déjà résolu par `ownerName`). */
  name: string;
  /** Code pays alpha-2 du domicile, `null` si inconnu (→ `XXX`). */
  home: string | null;
  /** Pays visités (alpha-2), dans l'ordre à afficher. */
  countries: readonly string[];
  year: number;
  /** Date d'émission, jour local AAAA-MM-JJ (`null` : remplissage). */
  issued: string | null;
  docNumber: string;
}

function pad(text: string): string {
  return text.slice(0, MRZ_LINE_LENGTH).padEnd(MRZ_LINE_LENGTH, FILLER);
}

function yymmdd(isoDate: string | null): string {
  const m = isoDate ? /^\d{2}(\d{2})-(\d{2})-(\d{2})$/.exec(isoDate) : null;
  return m ? `${m[1]}${m[2]}${m[3]}` : FILLER.repeat(6);
}

/**
 * Deux lignes de 44 caractères `A-Z0-9<` façon MRZ de passeport, purement décoratives :
 * `P<ESPNOM<<PRENOM<<<<…` puis numéro décoratif, année, date d'émission et codes alpha-3 des pays de l'année.
 * Troncature propre : on retire d'abord des prénoms entiers, puis on coupe le nom ; un code pays n'est
 * jamais coupé en deux (les derniers pays qui ne tiennent pas sont omis).
 */
export function buildMrz(input: MrzInput): [string, string] {
  const { surname, given } = mrzName(input.name);
  const prefix = `P${FILLER}${input.home ? iso3(input.home) : 'XXX'}`;
  const room = MRZ_LINE_LENGTH - prefix.length;
  const givenParts = given ? given.split(FILLER) : [];
  const compose = (s: string, g: string[]): string => `${s}${FILLER}${FILLER}${g.join(FILLER)}`;
  let body = compose(surname, givenParts);
  while (body.length > room && givenParts.length > 0) {
    givenParts.pop();
    body = compose(surname, givenParts);
  }
  if (body.length > room) body = surname.slice(0, room);
  const line1 = pad(`${prefix}${body.replace(/<+$/, '')}`);

  const head = `${input.docNumber}${FILLER}${input.year}${FILLER}${yymmdd(input.issued)}`;
  let line2 = head;
  for (const country of input.countries) {
    const next = `${line2}${FILLER}${iso3(country)}`;
    if (next.length > MRZ_LINE_LENGTH - 1) break;
    line2 = next;
  }
  return [line1, pad(line2)];
}

// ── Assemblage ────────────────────────────────────────────────────────────────

export interface PassportDocument {
  year: number;
  stats: PassportStats;
  map: YearMap;
  /** Pays visités, dans l'ordre de première visite. */
  countries: string[];
  home: string | null;
  /** Jour local AAAA-MM-JJ du premier vol effectué de l'année. */
  issued: string | null;
  docNumber: string;
  name: string;
  mrz: [string, string];
}

export interface PassportIdentity {
  displayName: string | null | undefined;
  /** Graine du numéro décoratif (identifiant utilisateur) ; repli sur le nom. */
  seed: string | null | undefined;
  fallbackName: string;
}

/** Tout ce que le document affiche pour une année, calculé en une passe pure. */
export function buildPassportDocument(
  flights: readonly Flight[],
  year: number,
  identity: PassportIdentity,
): PassportDocument {
  const yearFlights = flightsOfYear(flights, year);
  const stats = computePassportStats(yearFlights);
  const name = ownerName(identity.displayName, identity.fallbackName);
  const countries = visitedCountries(flights, year);
  const home = homeCountry(flights, year);
  const issued = issueDate(flights, year);
  const docNumber = documentNumber(identity.seed || name);
  return {
    year,
    stats,
    map: buildYearMap(flights, year),
    countries,
    home,
    issued,
    docNumber,
    name,
    mrz: buildMrz({ name, home, countries, year, issued, docNumber }),
  };
}
