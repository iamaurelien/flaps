/**
 * Parseur iCalendar (RFC 5545) de test, écrit indépendamment du code de production
 * (`src/shared/ical.ts`) : dépliage (CRLF + espace de continuation), découpe des propriétés,
 * déséchappement. Utilisé par `src/shared/ical.test.ts` et `test/passport.test.ts`.
 */

export interface ParsedProperty {
  name: string;
  value: string;
}

export interface ParsedEvent {
  props: ParsedProperty[];
}

export interface ParsedCalendar {
  calendar: ParsedProperty[];
  events: ParsedEvent[];
}

const encoder = new TextEncoder();

/** Découpe sur CRLF uniquement (lève si un LF isolé existe), retire les suites (espace initiale). */
export function unfold(ics: string): string[] {
  if (/[^\r]\n/.test(ics)) throw new Error('LF isolé trouvé : le fichier doit être en CRLF uniquement');
  const physical = ics.split('\r\n');
  if (physical[physical.length - 1] !== '') throw new Error('le fichier doit se terminer par CRLF');
  physical.pop();
  for (const line of physical) {
    if (line) expectOctets(line);
  }
  const logical: string[] = [];
  for (const line of physical) {
    if (line.startsWith(' ') && logical.length > 0) {
      logical[logical.length - 1] += line.slice(1);
    } else {
      logical.push(line);
    }
  }
  return logical;
}

export function expectOctets(line: string): void {
  if (encoder.encode(line).length > 75)
    throw new Error(`ligne de ${encoder.encode(line).length} octets > 75 : ${line.slice(0, 40)}…`);
}

/** Inverse de l'échappement RFC 5545 §3.3.11. */
export function unescapeIcs(value: string): string {
  return value.replace(/\\(.)/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

export function parseIcs(ics: string): ParsedCalendar {
  const lines = unfold(ics);
  const calendar: ParsedProperty[] = [];
  const events: ParsedEvent[] = [];
  let current: ParsedEvent | null = null;
  for (const line of lines) {
    const sep = line.indexOf(':');
    if (sep < 0) throw new Error(`ligne sans ':' : ${line}`);
    const propName = line.slice(0, sep);
    const value = line.slice(sep + 1);
    if (propName === 'BEGIN' && value === 'VEVENT') {
      current = { props: [] };
      continue;
    }
    if (propName === 'END' && value === 'VEVENT') {
      if (!current) throw new Error('END:VEVENT sans BEGIN');
      events.push(current);
      current = null;
      continue;
    }
    const prop = { name: propName, value };
    if (current) current.props.push(prop);
    else calendar.push(prop);
  }
  return { calendar, events };
}

/** Valeur d'une propriété obligatoire ; lève si absente. */
export function prop(ev: ParsedEvent | ParsedProperty[] | undefined, name: string): string {
  const props = Array.isArray(ev) ? ev : ev?.props;
  if (!props) throw new Error('événement manquant');
  const found = props.find((p) => p.name === name);
  if (!found) throw new Error(`propriété manquante: ${name}`);
  return found.value;
}
