/**
 * Zeit-/Datumsformatierung `de-DE` + Tages-Trenner. Pure Funktionen
 * (`now` injizierbar). Kalendertage in **lokaler** Zeitzone.
 */

const MESSAGE_TIME = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const DAY_LABEL = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
const DAY_LABEL_SHORT = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
const CONVERSATION_TIME = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' });
const CONVERSATION_DATE = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Lokaler Tages-Schlüssel `YYYY-MM-DD`. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Uhrzeit `HH:MM`. */
export function formatMessageTime(iso: string): string {
  return MESSAGE_TIME.format(new Date(iso));
}

/** Tages-Trenner-Label: „Heute", „Gestern", sonst `12. November 2026`. */
export function formatDayLabel(iso: string, now: Date = new Date()): string {
  const key = dayKey(iso);
  const todayKey = dayKey(now.toISOString());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = dayKey(yesterday.toISOString());
  if (key === todayKey) return 'Heute';
  if (key === yesterdayKey) return 'Gestern';
  const date = new Date(iso);
  if (date.getFullYear() === now.getFullYear()) return DAY_LABEL_SHORT.format(date);
  return DAY_LABEL.format(date);
}

/** Trenner vor dieser Nachricht, wenn der Tag gegenüber der vorigen wechselt. */
export function shouldShowDaySeparator(previousIso: string | null, currentIso: string): boolean {
  if (previousIso === null) return true;
  return dayKey(previousIso) !== dayKey(currentIso);
}

/** Konversationsliste: Uhrzeit heute, sonst Datum. */
export function formatConversationTime(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  if (dayKey(iso) === dayKey(now.toISOString())) return CONVERSATION_TIME.format(date);
  return CONVERSATION_DATE.format(date);
}

/** Dateigröße lesbar (`512 B`, `12,5 KB`, `3,2 MB`). */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const formatted = new Intl.NumberFormat('de-DE', { maximumFractionDigits: value >= 100 ? 0 : 1 }).format(value);
  return `${formatted} ${units[unit] ?? 'KB'}`;
}
