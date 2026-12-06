# ADR 0006 — Teststrategie (Unit/Integration/E2E, Last-Härtung, Budgets)

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `.github/workflows/ci.yml`, `apps/web/vitest.config.ts`,
  `apps/web/test/**`, `e2e/**`, `scripts/verify.mjs`

## Kontext

Die drei Testebenen haben unterschiedliche Kosten und Aussagekraft. Unter
Parallel-Last (pre-push startet web/api/sdk via turbo) waren reine
Timeout-Fehler zu sehen, keine Assertions-Fehler — also Last, kein
Produktdefekt. Zugleich darf die Suite weder hängen noch unbemerkt teuer
werden, und die Bundle-Größe ist ein Performance-Versprechen (Call-Panel mit
LiveKit lädt lazy, darf aber nicht unbegrenzt wachsen).

## Entscheidung

1. **Drei Ebenen, klare Zuständigkeit.**
   - **Unit (Vitest):** reine Logik, Krypto, Parser, Store-Reducer,
     Snapshot-freie Render-Tests. Keine echten Netzwerke.
   - **Integration:** API + echte Postgres/Redis, Auth/Sessions, WS, Envelopes,
     Multi-Device — der einzige Ort für DB-Semantik.
   - **E2E (Playwright):** zwei echte Nutzer im Chromium: Registrierung, E2EE,
     Chat, Datei, Reload/Unlock, Call inkl. SFrame, a11y-Smoke.
2. **Last-Härtung statt Retries.** `testTimeout`/`hookTimeout` = 30 s,
   `asyncUtilTimeout` = 10 s (unter dem Test-Timeout, damit ein echter Hänger
   auffällt), `pool: 'forks'`, `isolate: true`, `maxWorkers: '50%'`,
   `retry: 0`, deterministische Reihenfolge. Flakes bleiben sichtbar.
3. **Budgets sind hart.** Nach dem Web-Build prüft CI die JS-Chunk-Größen
   (Einstieg ≤ 700 kB, Einzelchunk ≤ 900 kB für den LiveKit-Chunk) und die
   Web-Testdauer (< 120 s). Überschreitung = roter Job mit klarer Meldung,
   keine Warnung; die Chunk-Tabelle (kB, gzip) steht im Job-Output.
4. **a11y ist Teil von E2E.** `@axe-core/playwright` prüft Login, Chat,
   Einstellungen und Call-Panel (Desktop + Mobil) auf `serious`/`critical`.
   Bestehende Befunde stehen begründet in einer Allowlist; Ziel: keine neuen.
5. **i18n-Vollständigkeit ist ein Test, kein Gefühl.** Ein Vitest prüft
   Schlüsselgleichheit DE/EN, leere Werte, deutsche Zeichenfolgen in EN-Werten
   (Heuristik + Allowlist) und die Schlüssel neuer UI-Bereiche (Sicherheit,
   Desktop, Wartung).

## Folgen

- **Positiv:** Fehlschläge sind aussagekräftig (Last vs. Defekt getrennt);
  Performance-/a11y-Regressionen werden im PR sichtbar, ohne Extra-Report.
- **Negativ:** Größere legitime Features (z. B. neue LiveKit-Fähigkeit) können
  das Budget sprengen und müssen bewusst angehoben oder gesplittet werden.
- **Negativ:** `retry: 0` ohne Screenshot-Baselines heißt: ein echter Flake
  kostet Zeit bis zur Behebung.
- **Risiko:** Die i18n-Heuristik kann False Positives liefern (Lehnwörter);
  die Allowlist ist das Ventil, nicht das Abschalten des Tests.

## Alternativen

- **Ein einziger E2E-Lauf für alles:** langsam, teuer, schlechte
  Fehlerlokalisierung. Verworfen.
- **Retries gegen Flakes:** verdeckt echte Race Conditions, macht die Laufzeit
  unvorhersehbar. Verworfen.
- **Weiche Budget-Warnungen:** werden ignoriert und sind damit kein Budget.
  Verworfen.
