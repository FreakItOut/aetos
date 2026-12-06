# ADR 0005 — Design-Tokens und Themes

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `apps/web/src/index.css`, `apps/web/src/lib/appearance.ts`,
  `apps/web/index.html` (Inline-Init), `apps/web/src/components/AppearanceSettings.tsx`

## Kontext

Die Oberfläche braucht mehrere Themes (Graphit, Mitternacht, Warm, Hell,
System), acht Akzentfarben, zwei Dichten, drei Schriftgrößen, hohen Kontrast
und eine Bewegungs-Einstellung. Ein Wechsel muss **ohne Flackern** und ohne
Re-Render der ganzen App passieren, und jede Kombination muss lesbar bleiben
(Kontrast AA). Komponenten sollen keine Farbwerte hart kodieren.

## Entscheidung

1. **Semantische CSS-Variablen als einzige Farbquelle.** Komponenten nutzen
   `var(--nx-*)` bzw. die Tailwind-Aliase `nx-bg`, `nx-surface`, `nx-text`,
   `nx-accent`, `nx-border`, `nx-danger` … Kein Hex-Wert in Komponenten.
2. **`@theme inline` in `index.css`** mappt die Tokens auf Tailwind
   (`--color-nx-*`), damit Utilities und Roh-CSS dieselbe Quelle haben.
3. **Zustand über `data-*`-Attribute auf `<html>`:** `data-theme`,
   `data-accent`, `data-density`, `data-fontscale`, `data-contrast`,
   `data-motion` (plus `data-theme-resolved` und `light`/`dark`-Klasse).
   Themes wechseln damit per CSS, nicht per React-State.
4. **`light-dark()` + `color-scheme`** für Hell/Dunkel: ein Token-Satz statt
   doppelter Blöcke; `System` folgt dem Betriebssystem ohne JS-Zwang.
5. **Inline-Init vor dem ersten Paint** (`index.html`): liest
   `nexus.appearance`, validiert gegen Allowlists (`pick`), setzt Attribute und
   `theme-color`. `initAppearance()` in `main.tsx` ist der Double-Check für
   Tests/Tauri. Defektes JSON/blockierter Speicher → HTML-Defaults bleiben.
6. **Akzent-Kontrast ist Teil des Tokens:** `--nx-accent-contrast` je Akzent,
   damit Text auf der Akzentfläche AA behält (z. B. Amber dunkel auf hell).

## Folgen

- **Positiv:** Kein Theme-Flackern, ein Codepfad für Web und Desktop, neue
  Themes sind reine CSS-Blöcke.
- **Positiv:** Hell/Dunkel bleibt automatisch konsistent, weil beide Farben im
  selben Token stehen.
- **Negativ:** `@theme inline` + `light-dark()` verlangt moderne Browser
  (Chrome/Edge/Safari aktuell); ältere Engines fallen auf `:root`-Defaults
  zurück.
- **Negativ:** Ein vergessenes `light-dark()` in einem neuen Token fällt erst
  im Hell-Theme auf — deshalb prüft der E2E u. a. Theme-Wechsel und Kontrast.
- **Risiko:** Rohe Hex-Werte in neuen Komponenten umgehen das System. Regel:
  nur semantische Tokens; Code-Review achtet darauf.

## Alternativen

- **Theme-Provider in React mit Context:** mehr Re-Renders, Flackern beim
  ersten Paint, kein Vorteil gegenüber CSS-Attributen. Verworfen.
- **Zwei getrennte Token-Blöcke (hell/dunkel) je Theme:** mehr Duplikate und
  Drift-Risiko. Verworfen zugunsten von `light-dark()`.
- **CSS-in-JS:** zusätzliche Laufzeit und Build-Abhängigkeit. Verworfen.
