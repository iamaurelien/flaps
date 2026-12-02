export const FLAP_ALPHABET = ' ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789:-+/.';

const ALPHABET_SET = new Set(FLAP_ALPHABET);

export function normalizeFlapChar(char: string): string {
  const clean = char
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase();
  const first = clean[0] ?? ' ';
  return ALPHABET_SET.has(first) ? first : ' ';
}

export function normalizeFlapText(input: string, length: number, align: 'left' | 'right' = 'left'): string {
  if (length <= 0) return '';
  const stripped = input
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toUpperCase();

  let mapped = '';
  for (const ch of stripped) {
    mapped += ALPHABET_SET.has(ch) ? ch : ' ';
  }

  if (mapped.length >= length) {
    return mapped.slice(0, length);
  }
  return align === 'right' ? mapped.padStart(length, ' ') : mapped.padEnd(length, ' ');
}

export function computeFlapSteps(from: string, to: string, maxSteps = 6): string[] {
  const start = normalizeFlapChar(from);
  const end = normalizeFlapChar(to);
  if (start === end) return [];

  const limit = Math.max(1, Math.floor(maxSteps));
  if (limit === 1) return [end];

  const len = FLAP_ALPHABET.length;
  const fromIdx = FLAP_ALPHABET.indexOf(start);
  const toIdx = FLAP_ALPHABET.indexOf(end);
  const distance = (toIdx - fromIdx + len) % len;

  const steps: string[] = [];
  if (distance <= limit) {
    for (let i = 1; i <= distance; i += 1) {
      steps.push(FLAP_ALPHABET.charAt((fromIdx + i) % len));
    }
    return steps;
  }

  for (let i = 1; i < limit; i += 1) {
    const offset = Math.round((i * distance) / limit);
    steps.push(FLAP_ALPHABET.charAt((fromIdx + offset) % len));
  }
  steps.push(end);
  return steps;
}
