const KEY = 'flaps:passport-open';

/** Le passeport a-t-il déjà été ouvert ? (mémorisé : on rouvre directement la fois suivante) */
export function readPassportOpen(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function writePassportOpen(open: boolean): void {
  try {
    if (open) window.localStorage.setItem(KEY, '1');
    else window.localStorage.removeItem(KEY);
  } catch {}
}
