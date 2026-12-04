/**
 * Zeit-/Datumsformatierung (DE/EN) + Tages-Trenner. Pure Funktionen
 * (`now` injizierbar). Kalendertage in **lokaler** Zeitzone.
 *
 * Standardsprache ist Deutsch — bestehende Aufrufer/Tests bleiben unverändert.
 */
import { intlLocale, messagesFor, type Language } from '../i18n/I18nProvider';

interface DateFormatters {
  messageTime: Intl.DateTimeFormat;
  dayLabel: Intl.DateTimeFormat;
  dayLabelShort: Intl.DateTimeFormat;
  conversationTime: Intl.DateTimeFormat;
  conversationDate: Intl.DateTimeFormat;
}

const FORMATTERS: Record<Language, DateFormatters> = {
  de: createFormatters('de'),
  en: createFormatters('en'),
};

function createFormatters(language: Language): DateFormatters {
  const locale = intlLocale(language);
  return {
    messageTime: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }),
    dayLabel: new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }),
    dayLabelShort: new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }),
    conversationTime: new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
    }),
    conversationDate: new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }),
  };
}

function formatters(language: Language): DateFormatters {
  return FORMATTERS[language];
}

/** Lokaler Tages-Schlüssel `YYYY-MM-DD`. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Uhrzeit `HH:MM`. */
export function formatMessageTime(iso: string, language: Language = 'de'): string {
  return formatters(language).messageTime.format(new Date(iso));
}

/** Tages-Trenner-Label: „Heute", „Gestern", sonst `12. November 2026`. */
export function formatDayLabel(
  iso: string,
  now: Date = new Date(),
  language: Language = 'de',
): string {
  const key = dayKey(iso);
  const todayKey = dayKey(now.toISOString());
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = dayKey(yesterday.toISOString());
  if (key === todayKey) return messagesFor(language)['time.today'];
  if (key === yesterdayKey) return messagesFor(language)['time.yesterday'];
  const date = new Date(iso);
  const fmt = formatters(language);
  if (date.getFullYear() === now.getFullYear()) return fmt.dayLabelShort.format(date);
  return fmt.dayLabel.format(date);
}

/** Trenner vor dieser Nachricht, wenn der Tag gegenüber der vorigen wechselt. */
export function shouldShowDaySeparator(previousIso: string | null, currentIso: string): boolean {
  if (previousIso === null) return true;
  return dayKey(previousIso) !== dayKey(currentIso);
}

/** Konversationsliste: Uhrzeit heute, sonst Datum. */
export function formatConversationTime(
  iso: string,
  now: Date = new Date(),
  language: Language = 'de',
): string {
  const date = new Date(iso);
  const fmt = formatters(language);
  if (dayKey(iso) === dayKey(now.toISOString())) return fmt.conversationTime.format(date);
  return fmt.conversationDate.format(date);
}

/** Dateigröße lesbar (`512 B`, `12,5 KB`, `3,2 MB`). */
export function formatFileSize(bytes: number, language: Language = 'de'): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 ? 0 : 1;
  const formatter = new Intl.NumberFormat(intlLocale(language), {
    maximumFractionDigits: digits,
  });
  return `${formatter.format(value)} ${units[unit] ?? 'KB'}`;
}
