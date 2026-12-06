/**
 * i18n-Vollständigkeit (DE/EN).
 *
 * Der Typecheck erzwingt bereits die Schlüsselmenge (`satisfies
 * Record<MessageKey, string>`), dieser Test prüft zusätzlich das, was der
 * Compiler nicht sieht:
 *
 *  1. DE/EN-Schlüsselmengen sind zur Laufzeit identisch (fängt `as`-Casts und
 *     dynamisch zusammengesetzte Tabellen ab).
 *  2. Keine leeren oder nur aus Whitespace bestehenden Werte.
 *  3. Platzhalter (`{name}`) stimmen je Schlüssel zwischen DE und EN überein —
 *     ein fehlender Platzhalter ist ein stiller UI-Bug.
 *  4. Keine deutschen Zeichenfolgen in EN-Werten (Heuristik + Allowlist mit
 *     Begründung). Reine Lehnwörter/Brandbegriffe wie „Chat" zählen nicht.
 *  5. Neue UI-Bereiche (Sicherheit, Desktop, Wartung) haben Schlüssel.
 *
 * Bewusst reine Logik (kein jsdom): läuft in Millisekunden und kann jederzeit
 * im pre-push mitlaufen.
 */
import { describe, expect, it } from 'vitest';
import { de } from '../src/i18n/messages.de';
import { en } from '../src/i18n/messages.en';

const DE = de as Record<string, string>;
const EN = en as Record<string, string>;

/**
 * Schlüssel, in denen deutscher Text in `en` **gewollt** ist. Jeder Eintrag
 * braucht eine Begründung, sonst ist die Allowlist wertlos.
 */
const GERMAN_TEXT_ALLOWLIST: Readonly<Record<string, string>> = {
  // Sprachbezeichnung in der Sprachauswahl — muss in beiden Sprachen deutsch
  // heißen, damit die Option eindeutig bleibt.
  'common.german': 'Sprachbezeichnung der Option „Deutsch" in beiden Sprachen.',
  // Suchfilter-Grammatik (`von:`, `vor:`, `nach:`, `hat:`): Der Parser in
  // `searchFilters` akzeptiert genau diese deutschen Token. Sie sind Syntax,
  // kein Fließtext — eine Übersetzung würde die Suche stillschweigend brechen.
  'search.filtersHelp':
    'Dokumentiert die literal geparste Suchsyntax (von:/vor:/nach:/hat:); ' +
    'die Tokens sind Suchgrammatik und dürfen nicht übersetzt werden.',
};

/** Umlaute/ß sind ein starkes Signal, aber nicht zwingend (z. B. „Deutsch"). */
const GERMAN_CHARACTERS = /[äöüßÄÖÜ]/;

/**
 * Eindeutig deutsche Wörter (bewusst ohne mehrdeutige Wörter wie „die", „hat",
 * „will", „also"). Wortgrenzen verhindern Treffer in englischen Komposita.
 */
const GERMAN_WORDS = [
  'und',
  'nicht',
  'wird',
  'werden',
  'sind',
  'der',
  'den',
  'dem',
  'ein',
  'eine',
  'einen',
  'einem',
  'einer',
  'für',
  'mit',
  'auf',
  'von',
  'beim',
  'noch',
  'nur',
  'auch',
  'bitte',
  'kann',
  'kannst',
  'muss',
  'soll',
  'haben',
  'wurde',
  'zwischen',
  'über',
  'aus',
  'bei',
  'oder',
  'wenn',
  'dann',
  'jetzt',
  'hier',
  'mehr',
  'alle',
  'ohne',
  'nach',
  'vor',
  'zur',
  'zum',
  'diese',
  'dieser',
  'dieses',
  'diesem',
  'kein',
  'keine',
  'schon',
  'immer',
  'wieder',
  'bis',
  'seit',
  'durch',
  'gegen',
  'unter',
  'gelöscht',
  'gesendet',
  'nachricht',
  'einstellungen',
  'anruf',
  'schlüssel',
  'gerät',
  'wartung',
  'sicherheit',
  'darstellung',
  'entwurf',
  'entwürfe',
  'benachrichtigungen',
  'datenschutz',
] as const;

const GERMAN_WORD_PATTERN = new RegExp(
  `(?:^|[^a-zäöüß])(${GERMAN_WORDS.join('|')})(?:$|[^a-zäöüß])`,
  'iu',
);

/** Platzhalter-Namen eines Templates, sortiert. */
function placeholders(template: string): string[] {
  return [...template.matchAll(/\{(\w+)\}/g)].map((match) => match[1] ?? '').sort();
}

/** Menschlich lesbare Liste für Fehlermeldungen. */
function list(values: readonly string[], limit = 12): string {
  const head = values.slice(0, limit);
  const rest = values.length - head.length;
  return rest > 0 ? `${head.join(', ')} … (+${rest} weitere)` : head.join(', ');
}

describe('i18n-Vollständigkeit: Schlüssel und Werte', () => {
  it('DE und EN haben exakt dieselben Schlüssel', () => {
    const deKeys = Object.keys(DE).sort();
    const enKeys = Object.keys(EN).sort();

    expect(enKeys, 'Nur in EN definiert').toEqual(deKeys);
  });

  it('keine leeren oder whitespace-only Werte', () => {
    const empty = [...Object.entries(DE), ...Object.entries(EN)]
      .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
      .map(([key]) => key);

    expect(empty, `Leere Werte: ${list(empty)}`).toEqual([]);
  });

  it('Platzhalter stimmen je Schlüssel zwischen DE und EN überein', () => {
    const mismatched: string[] = [];
    for (const key of Object.keys(DE)) {
      const deValue = DE[key];
      const enValue = EN[key];
      if (deValue === undefined || enValue === undefined) continue;
      const dePlaceholders = placeholders(deValue);
      const enPlaceholders = placeholders(enValue);
      if (dePlaceholders.join(',') !== enPlaceholders.join(',')) {
        mismatched.push(
          `${key} (de: {${dePlaceholders.join('},{')}} / en: {${enPlaceholders.join('},{')}})`,
        );
      }
    }

    expect(mismatched, `Platzhalter-Abweichungen: ${list(mismatched)}`).toEqual([]);
  });

  it('keine deutschen Zeichen in EN-Werten (außer Allowlist)', () => {
    const offenders = Object.entries(EN)
      .filter(([key]) => !(key in GERMAN_TEXT_ALLOWLIST))
      .filter(([, value]) => GERMAN_CHARACTERS.test(value))
      .map(([key, value]) => `${key} → „${value}"`);

    expect(offenders, `Deutsche Zeichen im EN-Text: ${list(offenders)}`).toEqual([]);
  });

  it('keine offensichtlich deutschen Wörter in EN-Werten (Heuristik)', () => {
    const offenders: string[] = [];
    for (const [key, value] of Object.entries(EN)) {
      if (key in GERMAN_TEXT_ALLOWLIST) continue;
      const match = GERMAN_WORD_PATTERN.exec(value);
      if (match !== null) {
        offenders.push(`${key} → „${value}" (Treffer: „${match[1]}")`);
      }
    }

    expect(offenders, `Deutsch klingende EN-Werte: ${list(offenders)}`).toEqual([]);
  });

  it('Allowlist-Einträge sind begründet', () => {
    for (const [key, reason] of Object.entries(GERMAN_TEXT_ALLOWLIST)) {
      expect(key in DE, `Allowlist-Schlüssel existiert nicht: ${key}`).toBe(true);
      expect(reason.length, `Begründung fehlt für ${key}`).toBeGreaterThanOrEqual(20);
    }
  });
});

describe('i18n-Vollständigkeit: neue UI-Bereiche', () => {
  /**
   * Erwartete Schlüssel-Untergruppen je Bereich. Der Test prüft den **Präfix**,
   * also mindestens einen Schlüssel pro Untergruppe — nicht jede einzelne Zeile.
   * Damit bleiben neue Texte innerhalb einer Gruppe frei, aber ein komplett
   * vergessener Bereich (z. B. Sicherheit) fällt sofort auf.
   */
  const AREA_EXPECTATIONS: ReadonlyArray<{ area: string; prefixes: readonly string[] }> = [
    {
      area: 'Sicherheit',
      prefixes: [
        'settings.sections.security',
        'settings.sessions.',
        'settings.devices.',
        'settings.totp.',
        'settings.passkeys.',
        'settings.keys.',
        'safety.',
        'resetE2EE.',
        'keyBackup.',
        'keyTransfer.',
      ],
    },
    {
      area: 'Desktop',
      prefixes: [
        'settings.sections.desktop',
        'settings.desktop.',
        'settings.desktop.autostart.',
        'settings.desktop.startMinimized.',
        'settings.desktop.closeToTray.',
      ],
    },
  ];

  for (const { area, prefixes } of AREA_EXPECTATIONS) {
    it(`Bereich ${area}: DE und EN haben die erwarteten Schlüsselgruppen`, () => {
      for (const prefix of prefixes) {
        const hasKey = Object.keys(DE).some((key) => key === prefix || key.startsWith(prefix));
        expect(hasKey, `DE: Pflichtgruppe fehlt im Bereich ${area}: ${prefix}`).toBe(true);

        const hasEnglish = Object.keys(EN).some((key) => key === prefix || key.startsWith(prefix));
        expect(hasEnglish, `EN: Pflichtgruppe fehlt im Bereich ${area}: ${prefix}`).toBe(true);
      }
    });
  }

  /**
   * „Wartung" liegt heute im Manager (Desktop-Control-Panel), nicht im
   * Web-Client. Der Test ist deshalb bedingt: Sobald der Web-Client einen
   * Wartungsbereich bekommt (`settings.sections.maintenance` o. Ä.), müssen
   * die zugehörigen Gruppen existieren — ohne dass der Test heute künstlich
   * Schlüssel verlangt, die es im Produkt nicht gibt.
   */
  it('Bereich Wartung: Schlüssel vollständig, sobald der Bereich existiert', () => {
    const maintenanceKeys = Object.keys(DE).filter(
      (key) => key.startsWith('settings.maintenance.') || key.startsWith('maintenance.'),
    );

    if (maintenanceKeys.length === 0) {
      // Kein Wartungsbereich im Web-Client: bewusst kein Zwangs-Schlüssel.
      expect(maintenanceKeys).toEqual([]);
      return;
    }

    // Sobald vorhanden: Titel/Bezeichnung, Beschreibung und Aktion müssen in
    // beiden Sprachen existieren und nicht leer sein.
    for (const suffix of ['title', 'description']) {
      const candidates = maintenanceKeys.filter((key) => key.endsWith(`.${suffix}`));
      expect(
        candidates.length,
        `Wartung: mindestens ein Schlüssel mit Suffix .${suffix} erwartet`,
      ).toBeGreaterThan(0);
    }
    for (const key of maintenanceKeys) {
      expect(EN[key], `Wartung: EN-Schlüssel fehlt: ${key}`).toBeTruthy();
      expect(EN[key]?.trim(), `Wartung: EN-Wert leer: ${key}`).not.toBe('');
    }
  });
});
