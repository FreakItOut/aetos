# Release & signierte Updates

Nexus-Updates werden mit **Ed25519** signiert. Der Manager prüft die Signatur
**vor** Download und Installation; ohne gültige Signatur wird ein Update
blockiert (außer `allowUnsignedUpdates` ist bewusst gesetzt).

## Feed-Format (`latest.json`)

```json
{
  "version": "0.4.0",
  "url": "https://updates.example.com/nexus-0.4.0.zip",
  "sha256": "<hex sha256 der ZIP>",
  "signature": "<base64 Ed25519>"
}
```

Signiert wird exakt:

```
version + "\n" + url + "\n" + sha256
```

`url` muss HTTPS sein (HTTP nur `localhost`/`127.0.0.1`/`::1` für Tests).

## Keypair erzeugen

```bash
node scripts/sign-update.mjs --init
# Default: %USERPROFILE%\.nexus\update-signing\{private.b64,public.b64}
# (ACL wird best-effort auf den aktuellen Benutzer gesetzt)
# optional: --out <dir>
```

`private.b64` **nie** einchecken/teilen; `keys/` und `*.b64`, `*.pem`,
`*.key` sind in `.gitignore`/`.dockerignore` ausgeschlossen. `--force`
überschreibt ein vorhandenes Keypair (nur bewusst).

Der private Schlüssel ist ein 32-Byte-Ed25519-Seed (base64). Public Key:
`NEXUS_UPDATE_PUBLIC_KEY` (32 Byte, base64).

## Feed signieren

```bash
node scripts/sign-update.mjs --feed latest.json \
  --key "$HOME/.nexus/update-signing/private.b64"
```

Das Skript schreibt `signature` in die Datei und gibt den Public Key aus.
Erneut signieren, nachdem `version`, `url` oder `sha256` geändert wurden.

## Public Key in den Manager einbetten

Der Key wird zur Build-Zeit eingebettet:

```bash
NEXUS_UPDATE_PUBLIC_KEY="$(cat ~/.nexus/update-signing/public.b64)" pnpm tauri build
# Windows PowerShell:
$env:NEXUS_UPDATE_PUBLIC_KEY = Get-Content "$HOME/.nexus/update-signing/public.b64" -Raw
pnpm tauri build
```

Ohne eingebetteten Key sind im **Release** Updates deaktiviert
(„Updates sind deaktiviert (kein Public Key eingebettet)“); es gibt keinen
stillen Laufzeit-Fallback. In **Debug**-Builds kann `NEXUS_UPDATE_PUBLIC_KEY`
zusätzlich zur Laufzeit gesetzt werden (Dev/QA). Ein Release-Build mit
eingebettetem Key ignoriert die Laufzeit-Variable (Trust-Root bleibt fest).

CI: Release-Job bricht ab bzw. setzt `NEXUS_UPDATE_PUBLIC_KEY` verpflichtend
aus dem Secret-Store — der Key ist kein Repo-Artefakt.

## Dev/Local ohne Signatur

In `manager-settings.json`:

```json
{ "updateUrl": "http://localhost:8081", "allowUnsignedUpdates": true }
```

Default ist `false`. Bei `true` akzeptiert der Manager unsignierte Feeds mit
einer deutlichen Warnung (`UpdateCheck.warnings`). Nur für lokale Tests.

## Release-Checkliste

1. ZIP bauen, SHA256 berechnen.
2. `latest.json` schreiben und mit dem privaten Key signieren.
3. `update-check` gegen den Feed: `signed: true`, `verified: true`.
4. `allowUnsignedUpdates` ist `false`; Feed ohne Signatur muss blockiert werden.
5. Private Keys nur im Secret-Store/Offline-Medium, niemals im Repo.
