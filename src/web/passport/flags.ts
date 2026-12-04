let cached: boolean | null = null;

function detect(): boolean {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 40;
    canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return true;
    ctx.textBaseline = 'top';
    ctx.font = '18px sans-serif';
    ctx.fillStyle = '#000';
    ctx.fillText('\u{1F1EB}\u{1F1F7}', 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) {
      if ((data[i + 3] ?? 0) > 0 && (data[i] !== data[i + 1] || data[i + 1] !== data[i + 2])) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Le navigateur sait-il dessiner les drapeaux en emoji ? (Windows affiche deux lettres à la place.)
 * Test unique : un drapeau tracé en noir sur un canvas contient des pixels colorés s'il est rendu en emoji couleur.
 * En cas de doute (pas de canvas), on suppose que oui.
 */
export function flagEmojiSupported(): boolean {
  cached ??= detect();
  return cached;
}
