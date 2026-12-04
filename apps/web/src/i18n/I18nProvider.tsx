import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { de, type Messages, type TranslationKey, type TranslationParams } from './messages.de';
import { en } from './messages.en';

export type Language = 'de' | 'en';

/** localStorage-Schlüssel der Sprachwahl. */
export const LANGUAGE_STORAGE_KEY = 'nexus.locale';

export const DEFAULT_LANGUAGE: Language = 'de';

const MESSAGES: Record<Language, Messages> = { de, en };

const INTL_LOCALES: Record<Language, string> = { de: 'de-DE', en: 'en-US' };

export function isLanguage(value: unknown): value is Language {
  return value === 'de' || value === 'en';
}

/** Gespeicherte Sprache lesen; ungültige/fehlende Werte fallen auf Deutsch zurück. */
export function readStoredLanguage(): Language {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_LANGUAGE;
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return isLanguage(stored) ? stored : DEFAULT_LANGUAGE;
  } catch {
    return DEFAULT_LANGUAGE;
  }
}

export function messagesFor(language: Language): Messages {
  return MESSAGES[language];
}

/** Intl-Locale für Zeit-/Datumsformatierung. */
export function intlLocale(language: Language): string {
  return INTL_LOCALES[language];
}

function interpolate(template: string, params?: TranslationParams): string {
  if (params === undefined) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * Übersetzt einen Schlüssel mit Fallback auf Deutsch.
 *
 * Plural: Bei numerischem `params.count` wird zuerst `<key>.one`/`<key>.other`
 * verwendet; existiert die Variante nicht, greift der Schlüssel selbst.
 */
export function translate(
  language: Language,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const table: Record<string, string | undefined> = MESSAGES[language];
  const fallback: Record<string, string | undefined> = de;
  const count = params?.count;
  const suffix = typeof count === 'number' ? (count === 1 ? '.one' : '.other') : '';

  let template: string | undefined;
  if (suffix !== '') {
    template = table[`${key}${suffix}`] ?? fallback[`${key}${suffix}`];
  }
  template ??= table[key] ?? fallback[key];
  if (template === undefined) return key;
  return interpolate(template, params);
}

export interface I18nContextValue {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: TranslationKey, params?: TranslationParams) => string;
  locale: string;
}

/** Ohne Provider bleibt die App deutsch (bestehende Tests/Storybook). */
const DEFAULT_CONTEXT: I18nContextValue = {
  language: DEFAULT_LANGUAGE,
  setLanguage: () => undefined,
  t: (key, params) => translate(DEFAULT_LANGUAGE, key, params),
  locale: intlLocale(DEFAULT_LANGUAGE),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_CONTEXT);

function applyDocumentLanguage(language: Language): void {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export function I18nProvider({ children }: { children: ReactNode }): ReactNode {
  const [language, setLanguageState] = useState<Language>(() => readStoredLanguage());

  useEffect(() => {
    applyDocumentLanguage(language);
  }, [language]);

  const setLanguage = useCallback((next: Language): void => {
    setLanguageState(next);
    applyDocumentLanguage(next);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
      }
    } catch {
      // Privater Modus o. Ä.: Sprache gilt für die Sitzung, ohne Persistenz.
    }
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      language,
      setLanguage,
      t: (key, params) => translate(language, key, params),
      locale: intlLocale(language),
    }),
    [language, setLanguage],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** Vollständiger Kontext (Sprache, Umschalter, Übersetzer). */
export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

/** Nur der Übersetzer — für Komponenten, die keine Sprache brauchen. */
export function useT(): I18nContextValue['t'] {
  return useContext(I18nContext).t;
}
