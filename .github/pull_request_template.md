## Was ändert dieser PR?

<!-- Kurz und konkret: Problem, Lösung, betroffene Bereiche. -->

## Warum?

<!-- Verweis auf Issue/Diskussion oder Begründung. Bei Sicherheitsfixes: Hinweis, dass die Details gemäß SECURITY.md nicht öffentlich diskutiert werden. -->

## Art der Änderung

- [ ] Bugfix
- [ ] Neue Funktion
- [ ] Doku / Community
- [ ] Abhängigkeiten / CI / Werkzeuge
- [ ] Sicherheitsfix (Details nicht im öffentlichen PR-Text)

## Wie wurde getestet?

<!-- Befehle und Ergebnisse, z. B. `corepack pnpm test`, betroffene E2E-Specs, manuelle Prüfung. -->

## Checkliste

- [ ] Tests für neue/geänderte Logik vorhanden bzw. begründet, warum nicht
- [ ] `corepack pnpm typecheck` und `corepack pnpm test` lokal grün
- [ ] UI-Texte in DE **und** EN ergänzt (falls UI betroffen)
- [ ] Keine Secrets, privaten Server-Adressen, IPs oder Zugangsdaten enthalten
- [ ] CHANGELOG-Abschnitt ergänzt (bei nutzerrelevanten Änderungen)
- [ ] Bei Version-Bump: `node scripts/bump-version.mjs` genutzt, alle Dateien konsistent
- [ ] Sicherheitsrelevante Meldungen: nicht öffentlich, siehe `SECURITY.md`
