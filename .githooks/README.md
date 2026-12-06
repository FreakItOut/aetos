# Git-Hooks fuer dieses Repository

Aktivieren (einmalig pro Klon):

```powershell
git config core.hooksPath .githooks
```

## `pre-push`
1. **Force-Push-Schutz:** erkennt, wenn ein Push Historie ersetzen würde
   (Remote-Stand ist kein Vorfahre des lokalen) – auch für `main`.
2. **Typecheck + alle Tests** über `pnpm typecheck` und `pnpm test`.
3. Bricht bei Fehlern ab.

Notausgänge (bewusst explizit, damit sie sichtbar bleiben):

| Variable | Wirkung |
|---|---|
| `SKIP_HOOKS=1` | alles überspringen |
| `ALLOW_FORCE=1` | Force-Push erlauben |
| `SKIP_TESTS=1` | nur Force-Push prüfen |

```powershell
# Beispiel: bewusster Force-Push
$env:ALLOW_FORCE=1; git push --force
# Beispiel: schneller Push ohne Tests (nur bei reinen Doku-Änderungen)
$env:SKIP_TESTS=1; git push
```

## `commit-msg`
Erzwingt **Conventional Commits** (`feat:`, `fix(api):`, `docs:`, `test:`, …)
und eine erste Zeile ≤ 100 Zeichen. Merge-, Revert-, Fixup- und
Squash-Commits sind ausgenommen.

## Warum diese Hooks statt GitHub-Branch-Schutz
Branch-Schutz auf privaten Repos erfordert GitHub Pro (4 US$/Monat). Diese Hooks
liefern lokal denselben Schutz: keine Force-Pushes, kein Push mit roten Tests.
Sie greifen **nur auf diesem Rechner**; ein zweiter Klon oder die GitHub-Web-UI
umgeht sie. Sobald mehrere Rechner/Personen mitspielen, ist Pro (oder ein
öffentliches Repo) die robustere Lösung.
