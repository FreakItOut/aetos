# Release-Workflow

`.github/workflows/release.yml` baut bei einem Tag `v*` (oder manuell) alle
Installer auf einem Windows-Runner und veröffentlicht ein GitHub-Release mit
`SHA256SUMS.txt`.

## Einmalig einrichten

Repository → **Settings → Secrets and variables → Actions**:

| Secret | Inhalt |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Inhalt von `%USERPROFILE%\.nexus\updater\key` |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | zugehöriges Passwort |

Eine API-URL-Variable ist **nicht** nötig: Die Releases sind **serverneutral**.
Der Client fragt die Server-Adresse beim ersten Start ab und speichert sie nur
lokal; die Artefakte enthalten keine Infrastruktur-Angaben des Erstellers.

## Release schneiden

```powershell
# Versionen bumpen (apps/web, apps/desktop, apps/manager) und committen
git tag v1.2.0
git push origin v1.2.0
```

Der Lauf baut Web, Server-Bundle, Client und Control Center, prüft Tests und
Typecheck und hängt die Artefakte an das Release. Dauer: ca. 20–40 Minuten.

## Ohne Secrets
Fehlt der Signing-Key, bricht der Tauri-Build ab (Updater-Signatur). Entweder
Secrets hinterlegen oder lokal bauen wie bisher.
