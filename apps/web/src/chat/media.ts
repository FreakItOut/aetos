/**
 * Bildquellen-Härtung für Markdown: nur `data:`/`blob:`/relative Quellen
 * laden — externe URLs werden nicht automatisch geladen (sonst IP-/Tracking-
 * Leak: `![](https://angreifer/pixel)` verrät IP + Online-Status).
 */

/** Externe, sichere http(s)-URL für einen manuellen Link? */
export function isSafeExternalUrl(source: string | undefined): boolean {
  if (source === undefined) return false;
  return /^https?:\/\//i.test(source.trim());
}

/** Darf diese Quelle als `<img>` geladen werden? */
export function isAllowedImageSource(source: string | undefined): boolean {
  if (source === undefined) return false;
  const value = source.trim();
  if (value === '') return false;
  const lower = value.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('blob:')) return true;
  // Protokoll-relative URL (`//host/...`) ist extern.
  if (value.startsWith('//')) return false;
  // Jedes Schema (`http:`, `https:`, `javascript:`, `mailto:`, …) ist extern.
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false;
  // Relative Quelle (`bild.png`, `/assets/x.png`, `#anchor`).
  return true;
}
