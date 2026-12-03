# Chat-Oberfläche — Manuelle Prüfanleitung

Zwei Browser-Profile (oder ein normal + ein Inkognito-Fenster), gegen die
lokale API. **Nur `apps/web`** wurde geändert; SDK/Protocol/Crypto unberührt.

## Voraussetzungen

- Postgres + Redis laufen in Docker (z. B. `corepack pnpm infra:up`).
- API migriert (`corepack pnpm db:migrate`, `corepack pnpm keys:generate`).
- Web-Build/Dev-Server: `corepack pnpm --filter @nexus/web dev` (Vite),
  API parallel: **`corepack pnpm --filter @nexus/api dev`**.
  (`pnpm.ps1` ist durch die ExecutionPolicy blockiert → immer `corepack pnpm …`.)
- Web-Paket verifizieren:
  - `corepack pnpm --filter "@nexus/web" build` → grün
  - `corepack pnpm typecheck` → grün
  - `corepack pnpm lint` → grün
  - `corepack pnpm --filter "@nexus/web" test` → Vitest, ≥ 6 Unit-Tests grün

## Test-Ablauf (zwei Browser-Profile „Alice" + „Bob")

### 1. Konten + E2EE-Setup
1. **Profil A**: registrieren (`/register`), anmelden → `/` (Chat).
   - E2EE-Setup-Screen: Passphrase **min. 12 Zeichen** + Bestätigung.
   - „Einrichten" → entsperrt (`status: ready`). Salt liegt in
     `localStorage['nexus.e2ee.salt']` (16 B base64); IndexedDB `nexus-e2ee`
     bleibt **verschlüsselt**; Master-Key nur im Speicher.
2. **Profil B**: zweites Konto registrieren + eigene Passphrase einrichten.
3. **Falsche Passphrase**: in einem Profil „Sperren" (Einstellungen →
   Chat-Schlüssel → Sperren oder Chat-Logout) → erneut entsperren mit
   **falscher** Passphrase → klare Meldung **„Passphrase falsch"**, kein
   Stacktrace. Mit richtiger Passphrase → `ready`.
4. **Fingerprint**: Einstellungen → **Chat-Schlüssel**: Fingerprint sichtbar;
   „Sperren" verwirft die Instanz; nach Entsperren wieder `ready`.
   (`lock()` beim Logout; IndexedDB bleibt verschlüsselt.)

### 2. Konversation anlegen
1. In **A**: „+" → **DM** mit `@<bob-handle>` (komma-separierte Handles
   möglich; DM genau 1, Gruppe ≥ 1 + Titel). → Konversation erscheint in der
   Sidebar (Name/Zeit/Unread-Badge), wird in **B** live angezeigt
   (`conversation.new`).
2. **Gruppe**: „+" → Gruppe mit `@alice, @bob`, Titel. In Gruppe rechte
   Mitgliederleiste (👥): **Mitglied hinzufügen** (Handle) / **entfernen**
   (nur Gruppen). Titel ändern. `conversation.updated` aktualisiert Liste +
   Mitglieder; **bei erhöhter `keyEpoch`**: Hinweis
   *„Neue Epoche – Sender Keys werden beim nächsten Senden neu ausgehandelt"*,
   beim nächsten Senden werden Sender Keys neu verteilt.

### 3. Nachrichten
1. **Senden**: Enter sendet, Shift+Enter Zeilenumbruch. Eigene Nachricht
   **optimistisch** sofort; kurz „wird gesendet …"; dann „gesendet"/„gelesen".
   In **B** erscheint sie live (`msg.new`), entschlüsselt. **Keine Duplikate**.
   (Intern: `encryptForConversation` → `requests` **sequenziell**; bei Gruppen
   zuerst Key-Distribution; eigene Nachricht per `local.clientId` ersetzt,
   sobald Server-Antwort **oder** Sync-Push mit gleicher `clientId` kommt.)
2. **Ältere**: bei > 50 Nachrichten „Ältere Nachrichten laden"
   (`before=<älteste seq>`); Reaktionen/Edits/Deletes aus älteren Seiten
   werden angewandt.
3. **Markdown**: `**fett**`, `*kursiv*`, Listen, Tabellen (GFM), Links,
   Inline-Code, **Code-Block** mit Syntax-Highlighting + **Copy-Button**.
4. **Antwort**: Hover → ↩ → Antwortzitat (`replyToMessageId`) + Quote oben.
5. **Reaktionen**: Hover → 😊 + Leiste 👍 ❤️ 😂 🎉; Klick togglet
   (`{ type:'reaction', action:'add'|'remove' }`); eigene Reaktion hervorgehoben.
6. **Bearbeiten** (nur eigene Text-Nachrichten): Hover → ✏️ → Composer;
   „Speichern" (`{ type:'edit',…}`); „bearbeitet". **Löschen** (nur eigene):
   Hover → 🗑️ (`{ type:'delete',…}`); „Nachricht gelöscht".
7. **Anhang**: 📎 → Datei wählen → Fortschritt (lesen/verschlüsseln/hochladen/
   senden) → `encryptAndUploadFile` → `{ type:'file', attachments:[ref] }`.
   In **B** Datei-Karte (Name, Größe); **Download** → `downloadFile` →
   entschlüsselter Blob. **Undecryptable** (z. B. fremder/fehlender Sender-Key):
   dezente Karte „Nachricht kann nicht entschlüsselt werden", Grund als
   Tooltip; **kein Absturz**.
8. **Senden fehlschlagen**: z. B. Netzwerk kappen oder **403 nach
   Mitgliederwechsel** (anderes Profil entfernt dich → erneut senden) →
   **Alert** + Nachricht **„nicht gesendet"** + **„Erneut senden"** (Retry,
   frisch verschlüsselt); kein Datenverlust.
9. **Schreibt-Indikator**: in **B** tippen → in **A** „… schreibt …";
   `start`, **2 s** Inaktivität → `stop`, beim Senden `stop`; eingehend **6 s**;
   eigener Nutzer ausgeschlossen.

### 4. Lesestand
- In **B** Nachricht lesen (Konversation sichtbar) → in **A** bei eigenen
  Nachrichten „gelesen"/„gelesen von x/y"; `read.updated`. Unread-Badge in der
  Sidebar; bei Sichtbarkeit `markRead(conversationId, höchste seq)`
  (`document.visibilityState === 'visible'`, `visibilitychange`/`focus`).
- Unread-Count live bei `msg.new`.

### 5. Präsenz
- Sidebar eigener Nutzer + Presence-Umschalter (**Online / Abwesend /
  Nicht stören**, wie `Home.tsx`); in **B** Presence-Dot; `presence.*`.
- `subscribe(userIds)` (komplette Liste) + `subscribeConversations(komplette
  Liste)` nach `status === 'open'` und bei jeder Listenänderung; **ein**
  `ChatSocket` im Chat-Context; Reconnect automatisch (SDK).

### 6. Safety Number
- Kopfzeile → **🛡️ Safety Number**: Peer-Geräte (`conversationDevices`),
  Nummer `safetyNumberForDevice(deviceId)`; Fallback
  `safetyNumberFor(peerIdentitySigningPublicKey(deviceId))`; **Kopieren**;
  Hinweis „über einen zweiten Kanal vergleichen". (Abhängig davon, dass
  `safetyNumberForDevice`/`peerIdentitySigningPublicKey` im SDK vorhanden sind.)

### 7. Navigation / Design
- `/` → **Chat**; `/directory` → bestehende Nutzerliste (`Home.tsx`);
  `/settings` unverändert + Eintrag **„Chat-Schlüssel"**; `Guard`/`PublicOnly`.
- Dunkles Tailwind-Design (`card`, `focus-ring`, Zinc/Indigo), responsive
  (Sidebar/Mitgliederleiste einklappbar, Mobile-Tauglichkeit), `Intl.DateTimeFormat('de-DE')`
  + Tages-Trenner („Heute"/„Gestern"/Datum).

### 8. Sprachchat testen (Phase 4c)
LiveKit lokal starten: **`corepack pnpm infra:rtc`** (SFU auf
`ws://localhost:7880`), API weiter mit `corepack pnpm --filter @nexus/api dev`,
Web mit `corepack pnpm --filter @nexus/web dev`. Zwei bis drei Browser-Profile
(Alice/Bob/Carol) anmelden, in derselben DM/Gruppe chatten.

1. **Call-Button** (📞) in der Kopfzeile (DM **und** Gruppe) → Overlay:
   Status „Verbinde …" → „Im Gespräch · Dauer"; Call-Status auch im Header.
2. **Teilnehmer + Sprechindikator**: alle Profile im Call; der grüne Punkt
   pulsiert beim Sprechen (Remote-Audio wird automatisch abgespielt).
3. **Mikrofon-Berechtigung**: beim ersten Start fragt der Browser. Verweigert
   man sie, startet der Call **ohne Mikrofon** (Hinweis + Mute-State).
4. **Mute** (🎙️/🔇) togglet; **Mikrofon-Geräteauswahl** (`enumerateDevices` +
   `switchActiveDevice('audioinput', id)`) wechselt das Eingabegerät.
5. **Screen-Share**: „🖥️ Text" bzw. „🎞️ Bewegung" → native Auswahl
   (Tab/Fenster/Bildschirm; Systemaudio je nach Browser). „Teilen beenden" oder
   die Browser-Leiste beendet die Freigabe (Overlay-State wird zurückgesetzt).
6. **Qualität** (Sehr gut/Gut/Schwach) und **Dauer** (0:00 → …) aktualisieren
   live; **Verlassen** bzw. **Escape** beendet den Call und räumt Audio/Tracks ab.
7. **Fehlerpfade**: Fremde Konversation/kein Mitglied → „Du bist kein Mitglied
   dieser Konversation."; SFU aus → „Sprachserver nicht erreichbar."
8. **Hinweis**: Medien sind transportverschlüsselt (DTLS-SRTP); SFrame-E2EE
   folgt. Der Call ist unabhängig vom Chat-Schlüssel (auch bei gesperrtem Chat
   möglich). RNNoise läuft über Vite-`?url`-Assets (Worklet + WASM), Fallback
   native `noiseSuppression`.

> Manuell zu prüfen: Mikrofon-/Screen-Share-Berechtigung des Browsers,
> Geräteauswahl mit realen Mikrofonen, sowie Audio in zwei Profilen
> gleichzeitig (Autoplay ggf. erst nach Klick erlaubt).

### 9. Desktop-Release (Tauri): API-URL
Im Dev-Betrieb lädt Tauri `http://localhost:5173`; die Web-App nutzt dann den
relativen Pfad `/api/v1`, den der Vite-Proxy an `http://localhost:8080`
weiterleitet → **`VITE_API_URL` wird ignoriert**. Im **Tauri-Release** wird die
Oberfläche von `tauri://localhost` geladen — relative `/api`-Pfade haben dort
kein Proxy-Ziel. Deshalb beim Release-Build **`VITE_API_URL`** auf die absolute
API setzen (siehe `apps/web/.env.example`), z. B.
`https://nexus.example.com/api/v1` — ohne Wert greift der lokale Default
`http://localhost:8080/api/v1`. Der WebSocket-Pfad bleibt unberührt: `ChatSocket`
nutzt die vom Server gelieferte absolute `wsUrl` (`PUBLIC_API_URL`), im
Tauri-Dev also `ws://localhost:8080/ws`.

## Bekannte Hinweise
- **Chunk-Warnung** beim Build (>500 kB, react-markdown/highlight.js) — nur
  Warnung; optional Code-Splitting. Kein Fehler.
- **Fortschritt** bei Anhängen ist stufenweise (SDK `encryptAndUploadFile`
  exponiert keine Byte-Progress-Events): reading → encrypting → uploading →
  sending → done.
- `safetyNumberForDevice` + `peerIdentitySigningPublicKey` werden parallel im
  SDK ergänzt; Typecheck erneut prüfen, falls noch nicht vorhanden.
