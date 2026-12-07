# Architektur — Chat- & Kommunikationsplattform (Arbeitstitel „Nexus")

> **Status:** Phase 0–4 + Desktop **implementiert** (Auth/Sessions/Geräte/Präsenz · E2EE-Kern · Text-Chat,
> Gruppen mit Sender Keys, verschlüsselte Dateianhänge · LiveKit-Sprachchat/Screen-Sharing inkl.
> **SFrame-Media-E2EE** · Tauri-2-Desktop). Details: README und [PROTOCOL.md](PROTOCOL.md).
> Verbleibende Phase-5-Themen: **Key-Backup ist umgesetzt** (passphrase-verschlüsselte
> Datei, §4.6 / PROTOCOL §12); offen: Device-Linking, MLS, Sealed Sender, produktiver
> TURN, Code-Signing. **Stand:** 2026-11-27
> **Prinzip:** Der Server ist _honest-but-curious_ — er darf niemals Klartext oder private Schlüssel sehen.

---

## 1. Zielbild & Scope

### 1.1 Muss-Funktionen (v1)

| Bereich                 | Funktion                                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **E2EE**                | Textnachrichten + Dateien Ende-zu-Ende verschlüsselt (X3DH + Double Ratchet für 1:1, Sender Keys für Gruppen); Server speichert nur Ciphertext |
| **Sprachchat**          | WebRTC (SFU-basiert), Opus mit hoher Bitrate/Low-Latency, DTLS-SRTP + **SFrame-Media-E2EE (implementiert)**                                    |
| **Rauschunterdrückung** | Client-seitig, KI-gestützt: RNNoise (WASM) in einer AudioWorklet-Pipeline, plus VAD-Gate                                                       |
| **Screen-Sharing**      | Web: `getDisplayMedia` bis 1080p/60 fps; Desktop: **native Capture-Bridge** (Rust), System-Audio, adaptive Bitrate                             |
| **Filesharing**         | Client-seitige Chunk-Verschlüsselung (AES-256-GCM), Direkt-Upload nach S3/MinIO via presigned URLs, Key nur im E2EE-Nachrichtenkanal           |
| **Accounts & Räume**    | Registrierung, Login (Passwort **oder** Passkey), TOTP-2FA, DMs & Gruppenkanäle                                                                |
| **Rich Messaging**      | Markdown, Code-Blöcke mit Highlighting, Threads/Replies, Reaktionen, Typing-Indikatoren, Read-Receipts                                         |
| **Präsenz & Push**      | Online/Abwesend/DND, Web-Push/APNs/FCM **ohne Klartextinhalt**                                                                                 |
| **Geräteverwaltung**    | Sitzungsübersicht, Revoke, Verifizierung neuer Geräte (Safety Number / QR)                                                                     |
| **Clients**             | Web-SPA **und Desktop-App (Tauri 2, Windows-first) von Anfang an**; identischer UI-/Krypto-/Media-Code, native Erweiterungen in Rust           |

### 1.2 Explizite Nicht-Ziele (v1)

- Kein Server-seitiges Volltext-Search über Nachrichteninhalte (unmöglich ohne Klartext; optional später: lokaler Suchindex pro Client).
- Kein MLS/keine Sealed-Sender-Metadatenverschleierung in v1 (Gruppen nutzen Sender Keys; SFrame-Media-E2EE ist implementiert, siehe §3.4).
- Keine föderierte Föderation (kein Matrix-Interop); einzelne Instanz, horizontal skalierbar.

---

## 2. Bedrohungsmodell

| Angreifer / Szenario                                         | Schutzmaßnahme                                                                                                                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Netzwerk-Angreifer** (MITM, Abhören)                       | TLS 1.3 überall, HSTS; Nachrichten ohnehin E2EE                                                                                                                                                                  |
| **Kompromittierter/neugieriger Server**                      | Nur Ciphertext, Prekeys (public), Metadaten; private Schlüssel verlassen das Gerät nie                                                                                                                           |
| **Server fälscht Prekey-Bundles (MITM/Rollback)**            | Signatur über Prekey-Bundle mit Identity Key; **Safety-Number-/QR-Verifikation** durch Nutzer                                                                                                                    |
| **Gestohlenes Gerät / Malware auf Client**                   | Forward Secrecy (Double Ratchet: alte Message Keys werden gelöscht), Post-Compromise Security (DH-Ratchet); At-Rest-Verschlüsselung des lokalen Key-Stores via OS-Keychain (Desktop) / Passphrase / WebAuthn-PRF |
| **Metadatenanalyse**                                         | Push nur generisch („Neue Nachricht"); optionale Ausbaustufe _Sealed Sender_; TURN-relay-only als Option gegen IP-Leaks bei P2P                                                                                  |
| **Böswilliger Gruppen-Admin (Mitgliedschafts-Manipulation)** | Server entscheidet Mitgliedschaft (Rest-Risiko, dokumentiert); Gruppenmitglieder über Safety-Number-Bündel verifizierbar                                                                                         |
| **XSS in der Web-App**                                       | Striktes CSP (Nonce-basiert), kein `innerHTML` für Nutzerinhalt, Markdown-Renderer mit Allowlist (sanitize), COOP/COEP                                                                                           |

**Bewusst akzeptierte Restrisiken (v1):** Der Server kennt _wer wann mit wem_ (Verkehrs-Metadaten), Dateigrößen und Onlinestatus. Vollständige Metadaten-Minimierung ist ein Forschungs-/Ausbaupfad, kein v1-Ziel.

---

## 3. Systemarchitektur

### 3.1 Komponentenübersicht

```
        ┌────────────────────────── Clients ────────────────────────────┐
        │  Web-SPA (Vite+React+Tailwind)       │  Desktop: Tauri 2 (Windows-first) │
        │  • packages/crypto  (E2EE-Kern)      │  • identische Web-UI (geteilt)    │
        │  • packages/media   (WebRTC/RNNoise) │  • native Capture-Bridge (Rust)   │
        │                                      │  • Master-Key im OS-Keychain      │
        └───────┬──────────────────┬──────────────────┬─────────────────┘
                │ HTTPS (REST)     │ WSS (Signaling/Events) │ WebRTC (Media)
                ▼                  ▼                  ▼
        ┌─────────────┐   ┌──────────────────┐   ┌──────────────────┐
        │ Caddy/Nginx │──►│ API-Gateway      │   │ LiveKit SFU      │
        │ TLS, HSTS   │   │ Fastify: REST+WS │   │ (Go, Rooms, Simulcast,
        │ Reverse-Proxy│  │ Rate-Limits, Auth│   │  SVC, SFrame-E2EE)
        └─────────────┘   └───┬───┬───┬──────┘   └────────▲─────────┘
                              │   │   │                   │ ICE/TURN
                    ┌─────────┘   │   └──────────┐        │
                    ▼             ▼              ▼        │
             ┌───────────┐ ┌───────────┐ ┌────────────┐ ┌────────────┐
             │PostgreSQL │ │  Redis    │ │ MinIO/S3   │ │  coturn    │
             │Metadaten, │ │Präsenz,   │ │verschlüss. │ │ TURNS/443  │
             │Ciphertext │ │Pub/Sub,   │ │Datei-Chunks│ │ für NAT-   │
             │Blobs      │ │Rate-Limit │ │            │ │ restrikt.  │
             └───────────┘ └───────────┘ └────────────┘ └────────────┘
```

**Designregel:** _Zwei getrennte Kanäle mit getrennten Sicherheitszielen_

1. **Datenkanal (Chat/Datei):** asynchron, Store-and-Forward, **E2EE auf Anwendungsebene** (Ciphertext liegt in Postgres/MinIO).
2. **Echtzeitkanal (Sprache/Video):** synchron, **Transportverschlüsselung** (DTLS-SRTP) + **SFrame-Media-E2EE (implementiert,** Key über Chat-Ratchet, §3.4). Signaling (SDP/ICE) ist nicht geheim — es sind nur Verbindungsbeschreibungen.

### 3.2 Datenfluss: Textnachricht (1:1, geräteweise)

```
Alice-Device A1 ──► (1) Double-Ratchet-Verschlüsselung pro Empfänger-Gerät
                       + Sync-Envelope für eigene Geräte (A2)
         │
         │  WSS  msg.send { conversationId, message{id, kind, ciphertext…}, envelopes[] }
         ▼
     API-Gateway  (2) Authz: ist A1 Gerät von Alice & Mitglied? Rate-Limit?
                  (3) TX: INSERT messages + message_envelopes  (nur Ciphertext)
                  (4) Redis PUBLISH  channel:device.<recipientDeviceId>
                  (5) ACK an Sender (messageId, serverTs)
         │
         ▼
   Alle WS-Gateways   (6) Jedes Gateway, das ein Zielgerät hält, pusht per WS
   ──────────────────►     msg.new (Envelope für genau dieses Gerät, inkl. Ratchet-Header)
                          Offline? → Gerät zieht beim Reconnect via sync.request(cursor)
```

**Wichtig:** Für eine DM mit 2 Geräten pro Nutzer entstehen 4 Ratchet-Sessions (A1↔B1, A1↔B2, A2↔B1, A2↔B2). Der sendende Client erzeugt daher _einen Ciphertext pro Empfänger-Gerät_ (Envelope-Splitting) plus Kopien an eigene Geräte. Das ist der Preis echter Multi-Device-E2EE und genau das Modell von Signal (libsignal).

### 3.3 Datenfluss: Verschlüsselter Dateiupload

```
1. Client: AES-256-GCM chunkweise (4 MiB), File-Key zufällig (32 B), Nonce = 4-B-Random ‖ 8-B-Chunk-Index
2. POST /attachments/init          → { attachmentId, presigned PUT-URLs (Chunk-Parallelität), chunkSize }
3. PUT <presigned>                 → MinIO/S3 erhält NUR Ciphertext-Chunks
4. POST /attachments/:id/complete  → Server prüft Größe/Hash (SHA-256 über Ciphertext)
5. Chat-Nachricht senden: E2EE-Payload enthält { attachmentId, fileKey, noncePrefix, name, mime }
6. Empfänger: GET /attachments/:id/urls → presigned GET-URLs → chunkweise entschlüsseln → Blob/Save
```

Der **File-Key** existiert ausschließlich im E2EE-Ciphertext der Nachricht. Der Server kennt nur Chunk-Anzahl, Größe und Ciphertext-Hash.

**Presigned URLs in HTTPS-Modi (Mixed-Content-Fix):** Die API hält zwei S3-Clients mit identischen Credentials, Path-Style und Checksummen-Verhalten:

| Client  | Env                                                              | Verwendung                                            |
| ------- | ---------------------------------------------------------------- | ----------------------------------------------------- |
| intern  | `S3_ENDPOINT` (z. B. `http://seaweedfs:8333`)                    | `HeadObject`/Bucket-Operationen, nur Server-zu-Server |
| presign | `S3_PUBLIC_ENDPOINT` (optional, z. B. `https://app.example.com`) | **alle** `getSignedUrl` für PUT/GET                   |

Browser/App rufen die presigned URLs direkt auf. In HTTPS-Modi (Native LAN/TS/Public, Docker-Prod) muss `S3_PUBLIC_ENDPOINT` deshalb auf einen **same-origin Proxy** zeigen (Pfad `/nexus-files/...`, z. B. Caddy `handle /nexus-files/* { reverse_proxy seaweedfs:8333 }`), sonst entstehen URLs auf `http://127.0.0.1:19000` bzw. interne Container-Hosts. Eine HTTPS-Seite blockiert diese als Mixed Content („failed to fetch“). Der Proxy muss den `Host`-Header unverändert weiterreichen, weil die SigV4-Signatur über den öffentlichen Host gebildet wird. Ohne `S3_PUBLIC_ENDPOINT` signiert die API wie bisher gegen `S3_ENDPOINT` (lokale Entwicklung, Loopback).

### 3.4 Datenfluss: Sprachkanal

```
Client A ──POST /rtc/token?room=<conversationId>──► API (prüft Mitgliedschaft)
                zurück: LiveKit-JWT (grants: roomJoin, canPublish/canSubscribe, Metadaten userId/deviceId)
Client A ──WebRTC──► LiveKit SFU ◄──WebRTC── Client B, C, …
   DTLS-SRTP (immer)  +  SFrame-E2EE (Key pro Raum/Epoche, verteilt über Chat-Ratchet)
```

**Zusammenspiel E2EE ↔ WebRTC-Signaling (explizit):**
Beide Welten bleiben entkoppelt und berühren sich an genau zwei Punkten:

1. **Autorisierung:** `POST /rtc/token` nutzt dieselbe Session/Mitgliedschaft wie der Chat. Ohne gültige, verifizierte Session kein Room-Join.
2. **Media-E2EE (implementiert):** Der Shared Key für SFrame wird als _normale E2EE-`control`-Nachricht_ (`call_key`, siehe PROTOCOL §11.1) über den Chat-Ratchet an alle Geräte des Raums verteilt. Der SFU sieht dann nur Chiffrat-Frames — selbst LiveKit kann nicht abhören.
   Das WS-Signaling transportiert nur SDP/ICE bzw. LiveKit-Signale. Es verlässt sich **nicht** auf die Chat-E2EE (kein Geheimnis nötig), ist aber per TLS/Cookie an die Session gebunden.

**SFrame-Media-E2EE — Umsetzung:**

- LiveKit-Client (`livekit-client`) wird mit `Room`-Option `encryption` + `ExternalE2EEKeyProvider` und dem E2EE-Worker erstellt; der 32-Byte-Key kommt aus dem Chat-Ratchet (`call_key`). Vor dem Mic-Publish wird `setE2EEEnabled(true)` gesetzt; der Status wird über `room.isE2EEEnabled` und `track.isEncrypted` geprüft und als Badge/Fingerprint in der UI gezeigt.
- **Agreement:** Teilnehmer sortieren ihre User-IDs; **niedrigster Rang** ist Owner (Wartezeit Rang × 1,5 s). Der Owner erzeugt den Key und broadcastet ihn, sobald `ParticipantConnected` eintrifft; Late-Join/neues Gerät adoptiert den Re-Broadcast. Auswahl: höchste `rotation`, Tie → niedrigster `ownerUserId`. Commit erst nach erfolgreichem Senden (`encryptCallKey` → `commitCallKey`); `clearCallKeys` im Teardown entfernt RAM- **und** Cache-Einträge (nicht bei Start/Rekey — Clear-Race; Force-New überschreibt den Key pro Owner).
- **Rotation/Revoke:** **Calls sind zwingend SFrame** — ist E2EE im Client gesperrt (`room.isE2EEEnabled` false / `setE2EEEnabled` fehlgeschlagen), wird der Call nicht gestartet bzw. beendet. Owner-/Call-Leave erhöht nur die `rotation`; **Mitglied entfernen** sowie **Device-/Session-Widerruf** erhöhen serverseitig `keyEpoch` der aktiven Konversationen, rotieren damit Chat-/Call-Keys und werfen das Gerät per `removeParticipant` aus laufenden Calls (Leave-/Revoke-Rekey, Kick best effort).
- **Threat Model:** Shared Key = jedes Konversationsmitglied kann ihn haben/teilen; SFrame schützt gegen Mitlesen durch SFU/Transport. Restgrenzen: **ohne Key-Backup** (PROTOCOL §12) fehlt einem neuen Gerät der alte Verlauf; mit Backup wird er übertragen. Kick ist best effort und ein bereits ausgestelltes LiveKit-Token bleibt bis zur TTL gültig (Default 600 s, max. 3600 s).

### 3.5 Desktop-Architektur (Tauri 2, Windows-first)

Der Desktop-Client ist **keine zweite App**, sondern eine Rust-Shell um denselben Web-Build (`apps/web`) — UI, Krypto- und Media-Pakete werden 1:1 wiederverwendet. Tauri ergänzt ausschließlich, was im Browser fehlt:

| Fähigkeit            | Umsetzung                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Screen-Capture**   | Rust: `windows-capture` (Windows Graphics Capture API) → BGRA-Frames → **H.264-Encoder** (Rust) → Encoded-Frames über lokalen Kanal in die WebView → WebCodecs `VideoDecoder` → `MediaStreamTrackGenerator` → `RTCPeerConnection`. Kein `getDisplayMedia` nötig (WebView2-Support dafür ist unzuverlässig). Feature-Detection + Fallback auf `getDisplayMedia`, falls verfügbar. |
| **System-Audio**     | Rust: WASAPI-Loopback → PCM 48 kHz → über Tauri-IPC (≈ 96 KB/s, unkritisch) → AudioWorklet → Track.                                                                                                                                                                                                                                                                              |
| **Mikrofon**         | Bleibt im WebView (`getUserMedia`) → RNNoise-Worklet-Pipeline (maximales Code-Sharing). Berechtigungen über Tauri-Permission-Handler.                                                                                                                                                                                                                                            |
| **Master-Key**       | OS-Credential-Store via `keyring`-Crate (Windows Credential Manager / macOS Keychain / libsecret) statt reiner Passphrase. IndexedDB hält nur den ciphertext-State.                                                                                                                                                                                                              |
| **Integrations**     | Tray, Badge, native Notifications, Autostart, Deep-Links (`nexus://` Einladungen/Gerätelinking), signierte Auto-Updates (`tauri-plugin-updater`).                                                                                                                                                                                                                                |
| **WebView-Speicher** | Persistent im App-Data-Verzeichnis (Keys überleben Neustart); Datenverzeichnis-Pfad wird dokumentiert für Backups.                                                                                                                                                                                                                                                               |

**Plattform-Reihenfolge:** Windows zuerst (höchste Abdeckung, WASAPI-Loopback verfügbar). macOS folgt (ScreenCaptureKit + Audio-Tap ab macOS 13, sonst kein System-Audio), danach Linux (PipeWire/Portal). Die Abstraktion liegt in `apps/desktop/src-tauri/crates/capture` hinter einem Trait, damit Plattform-Backends austauschbar sind.

**Risiko & Ausbaupfad:** Wenn die WebView-Brücke (Decode/Re-Encode) Qualität oder CPU-Kosten drückt, wird der Medienpfad vollständig nativ (Rust: `webrtc-rs`/LiveKit-Rust-SDK) und die WebView wird reine Steuer-UI. Der Desktop-Client wird in Phase 1 als Shell mitgescaffoldet, die Capture-Bridge kommt in Phase 4.

---

## 4. E2EE-Design im Detail

### 4.1 Schlüsselhierarchie

```
Passphrase / WebAuthn-PRF / OS-Keychain (Desktop)
  └─► Master-Key (Argon2id 64 MiB t=3, falls Passphrase; sonst Zufall 32 B)  [nur lokal]
        └─► verschlüsselt: Identity Key Store in IndexedDB (at rest)

Pro Gerät:
  Identity Key Pair        Ed25519 (signieren) + X25519 (DH)        [nie zum Server]
  Signed Prekey            X25519, signiert mit Identity-Key        [public → Server]
  One-Time Prekeys (100×)  X25519                                   [public → Server]

Pro Kontaktpaar:  Double-Ratchet-Session (X3DH als Bootstrapping)
Pro Gruppe:       Sender-Key-Chain pro (Gruppe, Sender-Gerät, Epoch)
Pro Datei:        File-Key (AES-256) + Nonce-Prefix — nur im Nachrichten-Ciphertext
```

**Bibliotheken (umgesetzt):** `@noble/curves` (X25519, Ed25519), `@noble/ciphers`
(XChaCha20-Poly1305), `@noble/hashes` (HKDF-SHA256, HMAC-SHA256, Argon2id, SHA-2) und
WebCrypto `AES-GCM` für Dateien. Ursprünglich war libsodium-WASM vorgesehen; noble
liefert dieselben Primitive als reines TypeScript — deterministisch in Node und
Browser testbar, ohne WASM-Init. Kein Primitiv ist selbst implementiert; die exakte
Spezifikation inklusive Domänentrennung steht in **[PROTOCOL.md](PROTOCOL.md)**.

### 4.2 X3DH + Double Ratchet (1:1, pro Gerätepaar)

- **X3DH:** Sender holt Prekey-Bundle (IK, SPK + Signatur, ggf. OPK) vom Server → DH-Strecke IK_A·SPK_B ‖ EK_A·IK_B ‖ EK_A·SPK_B ‖ EK_A·OPK_B → HKDF → Root-Key. Server sieht nur public Prekeys und kann die Signatur prüfen, aber nicht rechnen.
- **Double Ratchet:** DH-Ratchet bei jeder Antwort-Runde (Post-Compromise Security), symmetrischer Chain-Ratchet pro Nachricht (Forward Secrecy). Message Keys werden nach Benutzung gelöscht.
- **Header** (im Ciphertext gespeichert, nicht geheim): `{ dh: <pubkey>, pn, n, iv }`; **AD** = `IK_sender ‖ IK_recipient ‖ version`.
- **Out-of-Order / verlorene Nachrichten:** Skipped-Message-Keys mit Limit (MAX_SKIP = 1000) und Ablaufzeit (7 Tage), wie in der Signal-Spec.
- **Multi-Device:** Sender verschlüsselt pro fremdem Gerät ein Envelope + pro eigenem weiteren Gerät ein Sync-Envelope (identischer Klartext, eigene Ratchet-Kette).

### 4.3 Gruppen (Sender Keys, mit MLS-Ausbaupfad)

- **v1 — Sender Keys (Signal-Stil):** Jedes Mitglied erzeugt pro Epoch einen `ChainKey`+`SignatureKey`, verschlüsselt diesen einmal pro Empfänger-Gerät (via bestehender 1:1-Ratchet-Session) und rotiert die Epoch bei Membership-Change. Nachrichten werden mit dem _eigenen_ Sender Key verschlüsselt → **ein Ciphertext für alle**, signiert mit dem Signature Key (Integrität, kein Fremd-Spoofing).
- **Ausbaupfad — MLS (RFC 9420):** Für sehr große Gruppen oder starke Gruppen-PCS-Anforderungen Umstieg auf MLS (OpenMLS-WASM im Client, KeyPackage- und Commit-Blobs auf dem Server). Das Datenmodell ist darauf vorbereitet (`conversations.e2ee_mode`, `key_epoch`).

### 4.4 Dateiverschlüsselung (Spezifikation)

| Parameter  | Wert                                                                                                                                                                                                                                                                         |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cipher     | AES-256-GCM (WebCrypto)                                                                                                                                                                                                                                                      |
| Chunk      | 4 MiB Klartext → 4 MiB + 16 B Tag                                                                                                                                                                                                                                            |
| File-Key   | 32 B zufällig, einmalig pro Datei                                                                                                                                                                                                                                            |
| Nonce      | `random_prefix(4 B) ‖ chunk_index(8 B, BE)` — global unique pro Datei                                                                                                                                                                                                        |
| AAD        | `attachment_id ‖ chunk_index ‖ total_chunks ‖ version(1 B)` → schützt Reihenfolge, Vollständigkeit, Kontext-Bindung                                                                                                                                                          |
| Integrität | Der Client berechnet SHA-256 über den Ciphertext und meldet ihn beim `init`; der Server prüft beim `complete` die **Chunk-Größen** (kein Download) und speichert den Hash für den Client-Abgleich. Die inhaltliche Integrität sichern die AES-GCM-Tags (AAD) beim Empfänger. |
| Thumbnails | werden **vor** dem Upload client-seitig erzeugt und separat verschlüsselt (kein Metadaten-Leak durch Klartext-Bilder)                                                                                                                                                        |

### 4.5 Geräteverifizierung

- **Geräteidentität = Installations-ID:** Jeder Client persistiert pro
  Browser-Profil/App-Installation eine zufällige **Install-ID** (`[A-Za-z0-9_-]{8,64}`)
  und sendet sie als `x-nexus-device-install`. Der Server verwendet sie als
  Identität des `devices`-Rows: gleiche Install-ID → **dasselbe Gerät** (Name/
  Plattform werden aktualisiert), neue Install-ID → **neues Gerät** — auch bei
  identischem Name+Plattform. Das verhindert, dass zwei Browser („Chrome (Web)")
  dieselbe `deviceId` mit unterschiedlichen E2EE-Identitäten teilen (Peers würden
  sonst die `prekeyMessage` ignorieren → Auth-/GCM-Fehler). Ohne Header gilt der
  **Legacy-Fallback** über Name+Plattform; widerrufene Geräte werden nie
  wiederverwendet. Die CORS-Allowlist der API enthält alle drei Header, damit der
  Preflight der Desktop-Origins (`tauri://localhost`, `http://tauri.localhost`)
  den Login nicht blockiert. Die Install-ID ist **kein Secret** und kein
  Authenticator — sie ordnet nur Geräte zu (kein Zugriffsrecht). Widerrufene Geräte
  werden nie wiederverwendet; bei Storage-Verlust (gelöschte Browserdaten) entsteht
  eine neue Install-ID ⇒ **neues Gerät + neue E2EE-Identität**, alter Verlauf nur
  über ein Key-Backup (§4.6 / PROTOCOL §12).
- **Safety Number** (Signal-Stil, 60 Stellen, SHA-512 über sortierte Identity Keys) als Text/QR zum Vergleich.
- **QR-Gerätelinking:** Vorhandenes Gerät signiert dem neuen Gerät die Device-Zugehörigkeit + übergibt (per QR oder lokalem Kanal) eine verschlüsselte Key-Box mit den nötigen Sender-Keys/Own-Copies.
- **Verifikationsstatus** fließt in die UI („unverifiziertes Gerät") und in die Ratchet-Session (UI-Warnung wie bei Signal).

### 4.6 Lokaler Key-Store (IndexedDB + OS-Keychain)

Aufbau (DB `nexus-e2ee`): `identity`, `ratchetSessions` (je Kontakt-Gerät), `senderKeys`, `prekeysPrivate`, `meta`.
Alle Stores sind zusätzlich mit dem **Master-Key** (AES-GCM, `additionalData = storeName`) verschlüsselt. Master-Key-Quellen:

1. **Desktop:** OS-Credential-Store (`keyring`-Crate) — kein Prompt nötig, OS-geschützt.
2. **Web:** WebAuthn-**PRF-Extension** (Chrome/Safari/Edge), Fallback Passphrase über Argon2id(64 MiB, t=3).
3. **Key-Backup (implementiert):** `NexusE2EE.exportBackup(passphrase)` erzeugt eine
   passphrase-verschlüsselte JSON-Datei mit `plaintext/`, `session/` und `senderkey/`
   (Argon2id 64 MiB/t=3 → AES-256-GCM, PROTOCOL §12). `restoreBackup` füllt Lücken
   auf einem neuen Gerät (kein Overwrite laufender Ratchet-States); `identity/`,
   `prekeys/` und `meta/` bleiben bewusst draußen — das neue Gerät hat eine eigene
   E2EE-Identität. Der Server sieht weder Datei noch Metadaten.

Der Master-Key wird **nie persistiert** (außer im OS-Keychain des Desktops) und nie an den Server übertragen.

### 4.7 Was der Server _nicht_ kann

- Kein Klartext, keine privaten Schlüssel, kein File-Key, keine Nachrichteninhalte für Push.
- Kein Mitlesen der Medien bei aktiviertem SFrame-E2EE (siehe 5.2).
- Er _kann_: Traffic-Metadaten sehen, Mitgliedschaften verwalten, Zustellung verweigern (Denial-of-Service ist ein akzeptiertes Restrisiko, kein Klartext-Leak).

---

## 5. Echtzeit, Medien & KI-Noise-Suppression

### 5.1 Signaling & Events (Socket-Vertrag, JSON + Zod)

Client → Server: `auth.ticket`, `msg.send`, `msg.ack`, `msg.read`, `typing.start|stop`, `rtc.token_request`, `presence.set`, `device.link.*`, `sync.request{cursor}`, `ping`.
Server → Client: `msg.new`, `msg.updated`, `msg.deleted`, `receipt`, `typing`, `presence.updated`, `room.participants`, `sync.batch`, `key.distribution`, `error{code}`.
Jede WS-Message wird mit Zod validiert (shared `packages/protocol`), jede Verbindung hat ein Per-Connection-Rate-Limit und Heartbeat (30 s).

### 5.2 SFU-Entscheidung: LiveKit (bestätigt)

| Kriterium                          | LiveKit                                        | mediasoup                            |
| ---------------------------------- | ---------------------------------------------- | ------------------------------------ |
| Sprache/Betrieb                    | Go, Single-Binary, Docker offiziell            | Node/C++, in eigener App eingebettet |
| E2EE (SFrame)                      | **eingebaut** (Insertable Streams)             | selbst zu bauen                      |
| Simulcast/SVC/Bandwidth-Estimation | eingebaut                                      | eingebaut, mehr Handarbeit           |
| Screen-Share                       | eingebaut (`ScreenShareCaptureOptions`, Audio) | selbst zu bauen                      |
| Client-SDKs                        | Web/iOS/Android/RN/Flutter, Rust               | JS-Client, Rest selbst               |

→ **LiveKit self-hosted.** Liefert in Phase 4 genau die geforderten Features ohne Wochen an SFU-Eigenbau; mediasoup bleibt die Alternative, wenn volle Pipeline-Kontrolle (z. B. eigener Denoiser im SFU) Pflicht wird.

**TURN (Produktion, optional):** Lokal deckt der LiveKit-TCP-Fallback (7881) restriktive Netze ab; coturn ist daher nicht im Compose-Stack (nur `services/turn/turnserver.conf` als Referenz). Für Produktion mit NAT/Firewalls einen TURN-Server mit `use-auth-secret` (coturn-REST, HMAC), `external-ip` und TLS betreiben (Ports 3478/5349, Relay-Bereich) und LiveKit per `turn:`-Konfiguration darauf verweisen.

### 5.3 Opus-Profil

| Kontext          | Parameter                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| **Sprache**      | 48 kHz, **mono**, `maxaveragebitrate: 64_000`, `useinbandfec: 1`, `usedtx: 1`, `ptime: 20`, CBR aus, RED aktiv |
| **Musik/Hi-Fi**  | 48 kHz, **stereo**, `maxaveragebitrate: 256_000`, `useinbandfec: 1`, `usedtx: 0`                               |
| **Screen-Audio** | stereo, 128–192 kbps, `usedtx: 0`, Echo-Cancel sparsam                                                         |
| Verlust          | In-Band FEC + RED; SFU-NACK/PLI; BWE passt Bitrate in 100-ms-Zyklen an                                         |
| Latenz-Budget    | Aufnahme→Wiedergabe < 150 ms im gleichen Rechenzentrum (`ptime 20`, kein Jitter-Buffer > 60 ms)                |

### 5.4 KI-Rauschunterdrückung (RNNoise-Pipeline)

```
getUserMedia({ audio: { echoCancellation:true, autoGainControl:true, noiseSuppression:false,
                        channelCount:1, sampleRate:48000 } })
   └─► AudioContext(48k) ─► AudioWorkletNode("rnnoise")
          • 10-ms-Frames (480 Samples), RNNoise-WASM (GRU über 22 Bark-Bänder), SIMD
          • liefert Denoised-Samples + VAD-Wahrscheinlichkeit
   └─► GateNode (VAD-Prob < 0.6 → sanftes Ducking in 40 ms, Hold 250 ms)
   └─► MediaStreamAudioDestinationNode ─► ersetzter Track in RTCPeerConnection
```

- **Native `noiseSuppression: false`**, sonst Doppelverarbeitung. Fallback bei fehlendem AudioWorklet: native NS des Browsers.
- Optional Premium-Stufe: `@livekit/krisp-noise-filter` (kommerzielle Lizenz) — per Plug-in-Austausch, gleiche Pipeline.
- **WASM + SharedArrayBuffer** braucht COOP/COEP-Header (`cross-origin-isolated`) → in 8.2 berücksichtigt. In Tauri wird `crossOriginIsolated` über die WebView-Konfiguration gesetzt.
- Messbare Abnahme: SNR-Verbesserung ≥ 12 dB im Sprachband bei −5 dB rosa Rauschen (Testvektor in CI).

### 5.5 Screen-Sharing

- **Web:** `getDisplayMedia({ video: { width:{ideal:1920}, height:{ideal:1080}, frameRate:{ideal:60,max:60} }, audio: { systemAudio:true } })`
- **Desktop:** native Capture-Bridge (siehe 3.5) — gleiche Track-Semantik nach außen.
- `track.contentHint = "detail"` (Text/Präsentation) bzw. `"motion"` (Video); Quelle umschaltbar.
- Encoding: VP9/H.264 + **Simulcast** (3 Layer: 360p/720p/1080p) oder SVC; `degradationPreference: "maintain-resolution"` für Text.
- Bitrate adaptiv: 1,5–8 Mbps via `sender.setParameters({ encodings: [{ maxBitrate }] })`, gesteuert von BWE + `getStats()`. 1080p60 nur bei Bedarf; Batterie/CPU-Sparmodus 720p30.
- System-Audio: Web-Chrome/Edge ja, Firefox teils nein → Feature-Detection + UI-Hinweis; Desktop immer (WASAPI-Loopback).

---

## 6. Datenmodell

### 6.1 PostgreSQL (DDL-Skizze, gekürzt)

```sql
-- ── Identität & Zugriff ────────────────────────────────────────────────
CREATE TABLE users (
  id            uuid PRIMARY KEY,
  handle        citext UNIQUE NOT NULL,
  display_name  text   NOT NULL,
  email         citext UNIQUE,
  password_hash text,                       -- Argon2id, NULL wenn passkey-only
  avatar_key    text,
  totp_secret_enc bytea, totp_enabled boolean NOT NULL DEFAULT false,
  is_admin      boolean NOT NULL DEFAULT false,   -- nur Admin-API-Marker
  is_disabled   boolean NOT NULL DEFAULT false,   -- Login gesperrt, Sessions widerrufen
  created_at    timestamptz NOT NULL DEFAULT now(),
  is_deleted    boolean NOT NULL DEFAULT false
);
CREATE TABLE app_settings (                 -- serverweite Schalter (jsonb)
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE webauthn_credentials (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  credential_id bytea UNIQUE NOT NULL, public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0, transports text[], name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (                       -- Refresh-Token-Familien (Rotation)
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  token_hash bytea UNIQUE NOT NULL, family_id uuid NOT NULL, parent_id uuid,
  user_agent text, ip inet, created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL, revoked_at timestamptz
);
CREATE TABLE devices (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users,
  name text NOT NULL, platform text NOT NULL,
  install_id text,                    -- stabile Client-Installation (nullable/Legacy)
  created_at timestamptz DEFAULT now(), last_seen_at timestamptz, revoked_at timestamptz
);

-- ── E2EE-Schlüsselmaterial (nur PUBLIC) ───────────────────────────────
CREATE TABLE device_keys (
  device_id uuid PRIMARY KEY REFERENCES devices,
  registration_id int NOT NULL,
  identity_key_pub bytea NOT NULL,
  signed_prekey_id int NOT NULL, signed_prekey_pub bytea NOT NULL,
  signed_prekey_sig bytea NOT NULL, updated_at timestamptz DEFAULT now()
);
CREATE TABLE one_time_prekeys (
  device_id uuid REFERENCES devices, key_id int NOT NULL, pub bytea NOT NULL,
  used boolean NOT NULL DEFAULT false, PRIMARY KEY (device_id, key_id)
);
CREATE TABLE device_verifications (
  user_id uuid NOT NULL, verifier_device_id uuid NOT NULL, target_device_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('safety_number','qr','link')),
  verified_at timestamptz DEFAULT now(),
  PRIMARY KEY (user_id, verifier_device_id, target_device_id)
);

-- ── Konversationen ─────────────────────────────────────────────────────
CREATE TABLE conversations (
  id uuid PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('dm','group')),
  title text, created_by uuid, created_at timestamptz DEFAULT now(),
  e2ee_mode text NOT NULL DEFAULT 'ratchet'   -- 'ratchet' | 'sender_key' | 'mls'
    CHECK (e2ee_mode IN ('ratchet','sender_key','mls')),
  dm_key text UNIQUE,                          -- sha256(sortierte user-ids) für DM-Eindeutigkeit
  last_message_id uuid
);
CREATE TABLE conversation_members (
  conversation_id uuid REFERENCES conversations, user_id uuid REFERENCES users,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member')),
  joined_at timestamptz DEFAULT now(), left_at timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE conversation_devices (            -- welche Geräte sind „aktiv" im Raum
  conversation_id uuid REFERENCES conversations, device_id uuid REFERENCES devices,
  added_at timestamptz DEFAULT now(), PRIMARY KEY (conversation_id, device_id)
);
CREATE TABLE sender_key_distributions (        -- Sender-Key-Verteilung (Gruppen-E2EE)
  conversation_id uuid, sender_device_id uuid, epoch int NOT NULL,
  recipient_device_id uuid, ciphertext bytea NOT NULL, created_at timestamptz DEFAULT now(),
  PRIMARY KEY (conversation_id, sender_device_id, epoch, recipient_device_id)
);

-- ── Nachrichten (Server sieht nur Hüllen) ─────────────────────────────
CREATE TABLE messages (
  id uuid PRIMARY KEY, conversation_id uuid REFERENCES conversations,
  sender_user_id uuid NOT NULL, sender_device_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('text','file','system','call')),
  reply_to_id uuid REFERENCES messages, thread_root_id uuid REFERENCES messages,
  key_epoch int,                               -- Gruppen-Epoche (sender_key/mls)
  created_at timestamptz DEFAULT now(),
  edited_at timestamptz, deleted_at timestamptz
);
CREATE TABLE message_envelopes (               -- 1:1 → pro Gerät; Gruppe + sender_key → ein Eintrag
  message_id uuid REFERENCES messages ON DELETE CASCADE,
  recipient_device_id uuid,                    -- NULL = gemeinsamer Gruppen-Ciphertext
  ciphertext bytea NOT NULL, header jsonb NOT NULL,
  PRIMARY KEY (message_id, recipient_device_id)
);
CREATE TABLE reactions (
  message_id uuid REFERENCES messages, user_id uuid, emoji text,
  created_at timestamptz DEFAULT now(), PRIMARY KEY (message_id, user_id, emoji)
);

-- ── Dateien ────────────────────────────────────────────────────────────
CREATE TABLE attachments (
  id uuid PRIMARY KEY, uploader_user_id uuid NOT NULL,
  object_prefix text NOT NULL,                 -- s3://bucket/files/<id>/<chunk>.bin
  chunk_size int NOT NULL, chunk_count int NOT NULL, total_bytes bigint NOT NULL,
  ciphertext_sha256 bytea NOT NULL, created_at timestamptz DEFAULT now()
);
CREATE TABLE message_attachments (
  message_id uuid REFERENCES messages, attachment_id uuid REFERENCES attachments,
  position int NOT NULL, PRIMARY KEY (message_id, attachment_id)
);

-- ── Betrieb ────────────────────────────────────────────────────────────
CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY, user_id uuid NOT NULL, device_id uuid,
  endpoint text NOT NULL, p256dh text NOT NULL, auth text NOT NULL,
  created_at timestamptz DEFAULT now()
);
CREATE TABLE blocks (blocker_id uuid, blocked_id uuid, PRIMARY KEY (blocker_id, blocked_id));
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY, actor_user_id uuid, action text NOT NULL,
  target text, ip inet, meta jsonb, created_at timestamptz DEFAULT now()
);
```

**Hinweis:** `device_keys` und `one_time_prekeys` sind ab Phase 2 implementiert,
Konversationen, Nachrichten, Envelopes und Anhänge ab Phase 3 (Migration `0002_*`).
Bewusste Abweichungen vom ursprünglichen Entwurf (dokumentiert in PROTOCOL.md):

- Gruppen-Ciphertexte liegen als **opaker `group_payload`** in `messages`
  (statt einer `sender_key_distributions`-Tabelle) — Sender-Key-Distributionen
  reisen als normale Nachrichten (`kind='control'`).
- **Reaktionen** sind verschlüsselte Nachrichten (`kind='reaction'`) statt
  einer serverseitigen `reactions`-Tabelle (Emojis sind Nutzerinhalt).
- `conversation_devices` entfällt: Zielgeräte werden aus Mitgliedschaft ×
  aktiven Geräten abgeleitet (kein zusätzlicher Zustand).
- **Attachment-IDs werden clientseitig erzeugt**, damit die Chunk-AAD (deren
  Bindung die ID enthält) vor dem Upload berechnet werden kann.

**Warum bytea und nicht text?** Ciphertext ist binär; Base64 im JSON nur auf der Leitung, `bytea` in der DB. Für Nachrichten > ~4 KB: Blob extern ablegen — v1 hält Nachrichten in Postgres, Ausbaupfad dokumentiert.

### 6.2 Redis

| Zweck              | Struktur                                                                        |
| ------------------ | ------------------------------------------------------------------------------- |
| Präsenz            | `presence:<userId>` HASH { status, last_seen } mit TTL 60 s + Heartbeat-Refresh |
| Fan-out Multi-Node | Pub/Sub `device.<deviceId>` → WS-Gateways, die dieses Gerät halten              |
| Rate-Limits        | `rl:<scope>:<key>` Zähler mit TTL (Auth 5/min, msg 20/s/User, WS 60/min)        |
| Typing             | `typing:<conversationId>` (Hash, 5 s TTL), nur ephemeral, nie persistiert       |
| RTC-Room-Registry  | `room:<id>:participants` (Geräte-IDs, TTL)                                      |
| Idempotenz         | `msg.idem:<messageId>` 24 h (Doppelzustellung vermeiden)                        |

### 6.3 S3/MinIO-Layout

```
files/<attachmentId>/chunk-<index>.bin        # Ciphertext-Chunks (4 MiB)
avatars/<userId>/<hash>.webp                  # nicht E2EE-relevant, Bucket bleibt privat
```

Bucket privat; Zugriff **nur** über presigned URLs (PUT 15 min, GET 10 min), MIME `application/octet-stream` erzwungen, Größen-Caps pro Chunk (4 MiB + 64 KiB).

**Objektspeicher (Betrieb):** `profile storage` nutzt **SeaweedFS** (`chrislusf/seaweedfs:4.55`, S3-Gateway auf Host-Port 9000 → Container 8333). Grund: `minio/minio` ist auf Docker Hub nicht ziehbar (`pull access denied`, MinIO-Binary 410), `quay.io/minio/minio` verlangt Login (`401`). `pnpm infra:storage` startet SeaweedFS und legt den Bucket `nexus-files` idempotent an (`scripts/storage-init.mjs`). Der S3-Client signiert mit `requestChecksumCalculation`/`responseChecksumValidation = WHEN_REQUIRED`, damit presigned PUT/GET keine leere Body-Checksumme (`x-amz-checksum-crc32`) mitschleppen (SeaweedFS → `400 BadDigest`). Produktions-S3 jeder Art läuft über dieselben `S3_*`-Variablen; die Integrationstests nutzen einen In-Process-S3-Stub.

**Same-origin S3-Proxy (`S3_PUBLIC_ENDPOINT`):** In HTTPS-Deployments zeigt der Prod-Caddy `/nexus-files/*` auf `seaweedfs:8333`; `S3_PUBLIC_ENDPOINT` ist dann die öffentliche App-Origin ohne Pfad (z. B. `https://app.example.com`). Die API signiert die presigned PUT/GET-URLs gegen diese Origin, der Pfad bleibt `/<bucket>/files/<id>/chunk-<n>.bin`. Internal (`S3_ENDPOINT`) bleibt der Container-/Loopback-Host für `HeadObject` und Bucket-Checks. Native-Modi und die Tailscale-/Public-Varianten brauchen denselben Proxy samt `S3_PUBLIC_ENDPOINT`; sonst blockt der Browser die presigned URLs als Mixed Content bzw. ein Handy erreicht `127.0.0.1` nicht.

---

## 7. HTTP-API (Überblick)

```
POST   /api/v1/auth/register              { handle, displayName, password?, email? }
POST   /api/v1/auth/login                 { handle, password }        → Cookies + Geräte-Registrierung
POST   /api/v1/auth/webauthn/register/*   (Passkey-Optionen/Verify)
POST   /api/v1/auth/webauthn/login/*      (Passkey-Optionen/Verify)
POST   /api/v1/auth/totp/verify           (2FA-Schritt)
POST   /api/v1/auth/refresh               Rotation, Family-Invalidierung bei Reuse
DELETE /api/v1/auth/sessions/:id          Revoke
GET    /api/v1/devices                    Sitzungen + E2EE-Geräte
POST   /api/v1/devices/:id/revoke
PUT    /api/v1/keys/device                Identity + signed prekey + OPK-Pool hochladen
GET    /api/v1/keys/:userId/:deviceId     Prekey-Bundle (verbraucht OPK atomar)
GET    /api/v1/users/:handle              Profil (öffentlich minimal)
GET    /api/v1/conversations              Liste (mit letztem Nachrichten-Cursor)
POST   /api/v1/conversations              DM/Gruppe anlegen
POST   /api/v1/conversations/:id/members  Hinzufügen/Entfernen (→ Epoche rotieren)
GET    /api/v1/conversations/:id/messages?cursor=&limit=50
POST   /api/v1/attachments/init           { chunkCount, chunkSize, totalBytes, sha256 } → presigned PUTs
POST   /api/v1/attachments/:id/complete
GET    /api/v1/attachments/:id/urls       → presigned GETs
POST   /api/v1/rtc/token                  { room } → LiveKit-JWT (Autorisierung = Mitgliedschaft)
POST   /api/v1/push/subscribe             Web-Push-Subscription
GET    /api/v1/healthz  /readyz
```

Auth-Transport: **Access-Token** (JWT, 10 min, in-memory) + **Refresh-Token** (opaque, HttpOnly/`__Host-`-Cookie, SameSite=Lax, Rotation). WS-Auth über kurzlebiges Ticket (`POST /api/v1/ws/ticket`) im ersten Frame - im Desktop-Client über denselben Ticket-Weg (kein Cookie-Zwang).

### 7.1 Admin-/Händler-API

Der lokale Händler (Control-Panel/Manager) verwaltet Nutzer und Server-Einstellungen ausschließlich über `/api/v1/admin`. Es gibt **kein** Admin-Passwort und keine Admin-Session in der API: Der Manager erzeugt einen statischen Token (`NEXUS_MANAGER_TOKEN`, 32 Byte base64) in der Server-Umgebung. Die API akzeptiert **beide** Namen `MANAGER_TOKEN` und `NEXUS_MANAGER_TOKEN` gleichberechtigt (jeder für sich ≥ 32 Byte, konstanter Vergleich, keiner hat Vorrang). Der Token wird per `Authorization: Bearer <Token>` gesendet und **nie** geloggt oder auditiert (der Authorization-Header ist im Pino-Redact). Fehlt er oder ist er falsch: `401 manager_unauthorized`.

| Methode | Pfad                                   | Zweck                                                                                                                     |
| ------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/admin/stats`                         | Nutzer, deaktivierte Nutzer, Konversationen, Nachrichten, aktive Sessions, Storage-Bytes                                  |
| `GET`   | `/admin/users?query=&limit=50&cursor=` | Nutzerliste (Handle-Cursor, Suche über Handle/Anzeigename)                                                                |
| `POST`  | `/admin/users`                         | Nutzer anlegen (Handle, Passwort, optional Anzeigename/`isAdmin`)                                                         |
| `PATCH` | `/admin/users/:id`                     | Anzeigename, `isAdmin`, `isDisabled` ändern                                                                               |
| `POST`  | `/admin/users/:id/password`            | Passwort neu setzen (Argon2id, Policy); beendet **immer** alle Sessions/Geräte inkl. Call-Kick, optional Passkeys löschen |
| `POST`  | `/admin/users/:id/revoke-sessions`     | Alle Sessions über den bestehenden Revoke-Pfad beenden                                                                    |
| `GET`   | `/admin/settings`                      | `{ registrationOpen }`                                                                                                    |
| `PATCH` | `/admin/settings`                      | `registrationOpen` setzen                                                                                                 |

Sicherheitsgrenzen:

- **`isAdmin` ist nur ein Marker**, kein Rollensystem und keine Berechtigung für andere API-Routen. Admin-Rechte ergeben sich ausschließlich aus dem Manager-Token.
- **Deaktivieren** (`isDisabled=true`) widerruft alle aktiven Geräte und Sessions (Redis-Marker, WS-Notify) und entfernt die Geräte über den bestehenden `removeDeviceFromCalls`-Pfad aus laufenden Calls inkl. Key-Epoch-Rotation. Login (Passwort, Passkey, MFA-Abschluss) und Refresh werden danach mit `403 account_disabled` bzw. `401` abgewiesen.
- **Registrierung schließen** (`registrationOpen=false`) lässt `POST /auth/register` mit `403 registration_closed` scheitern. `POST /admin/users` bleibt davon unabhängig nutzbar. Die Migration seedet `true`; fehlt der Schlüssel oder ist der Wert kein Boolean, gilt **fail-closed** (`false`) und die API loggt eine Warnung.
- **Passwort-Reset** (`POST /admin/users/:id/password`) widerruft immer alle Sessions und Geräte des Nutzers über denselben Revoke-Pfad wie die Deaktivierung (Redis-Marker, WS-Notify, Call-Kick/Epoch-Rotation). Mit `revokePasskeys=true` werden zusätzlich alle WebAuthn-Credentials gelöscht; die Antwort enthält `{ ok, revokedSessions, revokedPasskeys }`.
- Alle Admin-Aktionen schreiben Audit-Einträge mit `actorUserId = NULL` und Ziel-ID, aber **ohne** Passwörter, Hashes oder den Manager-Token: `admin.user.create`, `admin.user.update`, `admin.user.password`, `admin.user.passkeys.revoke`, `admin.user.sessions.revoke`, `admin.settings.update`.
- Admin-Routen sind auf **120 Requests/Minute** limitiert und werden nicht über CORS/öffentliche Client-Dokumentation beworben; der Token ist ein Server-zu-Server-Geheimnis.

---

## 8. Sicherheit & Betrieb

### 8.1 Authentifizierung

- Passwörter: Argon2id (64 MiB, t=3, p=1), optional Breach-Check via HIBP k-Anonymity.
- Passkeys: WebAuthn (SimpleWebAuthn), Discoverable Credentials, `userVerification: required`; Passkey kann **allein** (passwortlos) oder als 2. Faktor dienen.
- 2FA: TOTP (RFC 6238) + 10 Recovery Codes (gehasht).
- Session-Härtung: Refresh-Rotation mit Reuse-Detection → ganze Family invalidieren; Geräteliste mit sofortigem Revoke; `audit_log` für Login- und E2EE-relevante Aktionen.
- **Wichtig:** Auth-Session ≠ E2EE-Identität. Login auf neuem Gerät erzeugt neue E2EE-Keys → Verifikations-Flow (Safety Number/QR).

### 8.2 Transport, Header, Rate-Limits

- **TLS 1.3 only**, HSTS (`max-age=63072000; includeSubDomains; preload`).
- **CSP (strikt, Nonce):** `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'nonce-…'; connect-src 'self' wss: https:; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'`.
- **COOP/COEP/CORP** für `crossOriginIsolated` (RNNoise-WASM + SharedArrayBuffer). Externe Embeds werden in v1 nicht unterstützt (Links öffnen extern).
- **Permissions-Policy:** `camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=()`.
- **CORS:** Default Same-Origin-Deployment (eine Domain via Reverse-Proxy) → keine Lockerung. Falls getrennte Origins: strikte Allowlist + `credentials: true` + CSRF-Double-Submit-Token für cookie-authentifizierte REST-Calls. Desktop/Tauri nutzt Ticket-Auth + exakt gesetzten Origin.
- **Rate-Limits (Redis):** Auth 5/min/IP mit exponentieller Sperre; Register 3/h/IP; Nachrichten 20/s/User; WS 60/min/Verbindung; Uploads 20/h/User; Presign 100/min/User. 429 mit `Retry-After`.
- **Upload-Validierung:** Gesamtgröße, Chunk-Zahl-Cap, nur `.bin`, Content-Length-Prüfung, Quotas pro Nutzer; S3-Policies verbieten Chunk-Überschreiben.
- WS: Origin-Check, `maxPayload` 256 KB, Heartbeat/Timeout (30 s), Backpressure-Handling.

### 8.3 Secrets & Konfiguration

- `.env` nur lokal (in `.gitignore`), Produktion über Docker-/K8s-Secrets; Rotation für JWT-Secret, VAPID-Keys, LiveKit-API-Key, DB-Passwort, `MANAGER_TOKEN`/`NEXUS_MANAGER_TOKEN`.
- **`MANAGER_TOKEN` / `NEXUS_MANAGER_TOKEN`** (jeweils mind. 32 Byte base64) sind der einzige Admin-Zugang; beide gesetzten Werte werden akzeptiert, der Manager erzeugt und rotiert sie. Sie stehen weder in Logs noch in Audit-Einträgen und werden nicht an Clients ausgeliefert.
- JWT: EdDSA (Ed25519), issuer/audience gesetzt, 10 min Gültigkeit; Refresh-Hashes in DB.
- Logs: **niemals** Nachrichteninhalte; Redaction via Pino `redact`, keine IP in Anwendungslogs außer Auth-Audit.

### 8.4 Observability

- `/healthz` (Liveness), `/readyz` (DB+Redis+MinIO), OpenTelemetry-Traces (Fastify + LiveKit), Prometheus-Metriken (WS-Verbindungen, Envelope-Latenz p95, Zustellfehler, SFU-Paketverlust).
- Keine Klartext- oder User-ID-Labels in Traces/Logs.

### 8.5 Deployment-Topologie

```
docker-compose (Dev & Single-Node-Prod), Services in Profilen:
  Default (ohne Profil): postgres (Volume, WAL), redis (AOF)          → Chat
  profile storage:       seaweedfs (S3-Gateway, Volume) + Bucket-Init  → nur Datei-Anhänge
  profile edge:          caddy (TLS-Terminierung, Reverse Proxy)     → Ports 80/443
  profile rtc:           livekit (WS/HTTP 7880, TCP-Fallback 7881, UDP 50000–50100)
  api (Fastify, 2+ Replicas hinter Caddy) → 8080; web (statisches Build, von Caddy serviert)
```

- **Start-Reihenfolge & Schema-Guard:** `infra:up` → `db:migrate` → API. Der API-Start prüft über `information_schema.tables` die Kerntabellen und bricht bei unvollständiger DB mit Auflistung der fehlenden Tabellen + `db:migrate`-Hinweis ab (fail fast, kein stiller Weiterbetrieb). Die Integrationstests migrieren ihre eigene `nexus_test`-DB selbst.
- **Lokale Startprofile:** `pnpm infra:up` startet nur Postgres + Redis; `pnpm infra:storage` ergänzt SeaweedFS (`--profile storage`, inkl. Bucket-Init); `pnpm infra:edge`/`infra:rtc` die übrigen Profile. S3 ist für den Chat nicht nötig — jeder S3-kompatible Dienst läuft über dieselben `S3_*`-Variablen (siehe README).
- **RTC (Phase 4):** `profile rtc` startet LiveKit (HTTP/WS 7880, TCP-Fallback 7881, UDP-Medien 50000–50100; Image gepinnt auf `v1.13.11`). Konfig: `services/livekit/livekit.yaml`.
- **Node-IP (Docker Desktop):** Der SFU muss die **Host-LAN-IP** bewerben (`NODE_IP`/`--node-ip`), sonst sieht der Browser nur Container-/Hairpin-Kandidaten und ICE scheitert (Signaling ok, Call bricht sofort; `publisherCandidates` zeigen `172.x`/`srflx` statt der LAN-IP). `pnpm infra:rtc` (`scripts/infra-rtc.mjs`) ermittelt die primäre LAN-IPv4 (192.168./10., ohne WSL/Hyper-V/`vEthernet`/Docker-Bridges), respektiert `LIVEKIT_NODE_IP` als Override und startet das RTC-Profil. Bei IP-Wechsel erneut ausführen. Produktion: öffentliche IP bzw. TURN mit `external-ip`/`use-auth-secret` + TLS (`use_external_ip` nur bei korrektem NAT-Setup). Die API signiert kurzlebige LiveKit-JWTs (`POST /api/v1/rtc/token`, Identity `${userId}:${deviceId}`, Room = Konversations-ID, TTL `LIVEKIT_TOKEN_TTL_SECONDS`); `LIVEKIT_API_KEY/SECRET` sind in Produktion Pflicht und müssen zum SFU passen; `LIVEKIT_URL` ist produktiv Pflicht, muss `wss://` sein und darf nicht auf localhost zeigen (z. B. `wss://rtc.example.com`, TLS über Caddy).
- **Kick/Geräte-Widerruf:** Beim Entfernen eines Mitglieds bzw. beim Geräte-Widerruf ruft die API `RoomServiceClient.removeParticipant` für jedes Gerät/das betroffene Gerät auf (best effort), damit niemand trotz gültigem Token im laufenden Call bleibt.
- **Key-Backup (Geräte-Umzug):** Läuft rein clientseitig als passphrase-verschlüsselte Datei (PROTOCOL §12); die API hat keinen Anteil, speichert keine Kopie und sieht keine Metadaten. Ohne Backup bleibt alter Verlauf (`plaintext/`, `session/`, `senderkey/`) auf einem neuen Gerät unlesbar.
- **WebRTC-Ports/TURN:** LiveKit braucht den UDP-Bereich und den TLS-Fallback; coturn ist nicht im Default-Stack, produktiv eigenständig mit `use-auth-secret` (HMAC), `external-ip` und TLS (siehe §5.2).
- **Desktop (Tauri 2):** Release bündelt den Web-Build (`frontendDist`) und lädt ihn unter `tauri://localhost` → relative API-Pfade funktionieren dort nicht. Deshalb fragt der Client beim ersten Start die Server-Adresse ab (`ServerSetupGate`, gespeichert in `localStorage`) und ist damit **serverneutral**; optional lässt sich eine feste Basis per `VITE_API_URL` einbacken. Die API muss dieselbe erreichbare Basis liefern (`PUBLIC_API_URL` für WS). Cross-site-Refresh: Für Tauri-Origins setzt die API das Refresh-Cookie mit `SameSite=None; Secure` (sonst `Lax`), sonst wird es bei `POST /auth/refresh` nicht gesendet. WebView2 158 stellt `getUserMedia`/`getDisplayMedia` bereit (Capture-Pipeline verifiziert; ohne Fake-Flags greift der WebView2-eigene Permission-Prompt, kein Tauri-Handler). Code-Signing (Authenticode) ist für die Auslieferung erforderlich und nicht im Repo konfiguriert.
- Skalierung: API ist zustandslos (Fan-out über Redis) → horizontale Replicas ohne Sticky Sessions. Postgres-Metadaten bleiben klein; der Objektspeicher trägt das Volumen.
- Backups: PG `pg_dump`/WAL + Objektspeicher-Versionierung; Backups zusätzlich verschlüsseln (Existenz/Größen sind sensibel, Inhalte nicht lesbar).

---

## 9. Monorepo-Ordnerstruktur

```
chat/
├─ apps/
│  ├─ web/                 # Vite + React + Tailwind SPA (dunkles UI), Router, Stores
│  ├─ api/                 # Fastify: REST + WebSocket-Gateway + Worker
│  └─ desktop/             # Tauri 2 (ab Phase 1 als Shell, Capture-Bridge in Phase 4)
│     ├─ src/              # nur Tauri-Bootstrapping; lädt den Web-Build bzw. Dev-Server
│     └─ src-tauri/
│        ├─ crates/capture # Trait + Backends: windows-capture, WASAPI-Loopback (macOS/Linux später)
│        ├─ crates/keyring # Master-Key im OS-Credential-Store
│        └─ src/           # Commands (IPC), Permission-Handler, Tray, Updater, Deep-Links
├─ packages/
│  ├─ protocol/            # Zod-Schemas: WS-Events, REST-DTOs, Fehlercodes (geteilt)
│  ├─ crypto/              # E2EE-Kern: X3DH, Double Ratchet, Sender Keys, Datei-Krypto
│  ├─ sdk/                 # Client-SDK: REST-Client, WS-Client, Krypto-Orchestrierung
│  ├─ media/               # WebRTC-Helper, Opus-Profile, RNNoise-Worklet, Screen-Share-Abstraktion
│  ├─ ui/                  # Design-System (Tailwind-Presets, Komponenten, Icons)
│  └─ config/              # tsconfig, eslint, prettier, shared Konstanten
├─ services/
│  ├─ livekit/             # livekit.yaml, Dockerfile
│  └─ turn/                # turnserver.conf
├─ infra/
│  ├─ docker-compose.yml
│  ├─ caddy/Caddyfile
│  └─ init-db/01-extensions.sql
├─ docs/
│  ├─ ARCHITECTURE.md      # ← dieses Dokument
│  ├─ PROTOCOL.md          # (Phase 2) exakte E2EE-Spezifikation + Testvektoren
│  └─ THREAT-MODEL.md      # (Phase 2) vertieft
├─ package.json            # pnpm workspaces + Turborepo
├─ turbo.json
└─ .env.example
```

**Tooling:** pnpm workspaces + Turborepo, TypeScript strict (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`), ESLint + Prettier, Vitest (Unit/Properties), Playwright (Web-E2E), `tauri-driver`/WebDriver (Desktop-E2E, Phase 4), k6 (Lasttests WS), Trivy (Image-Scan), GitHub Actions CI.

---

## 10. Roadmap (Phasen mit Abnahmekriterien)

| Phase                    | Inhalt                                                                                                                                                                                                          | Definition of Done                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0 — Setup**            | Monorepo (pnpm+Turborepo), Tooling, CI, docker-compose (PG/Redis/MinIO/LiveKit/coturn/Caddy), `.env.example`, Healthchecks, **Tauri-2-Scaffold** (lädt Web-Build)                                               | `docker compose up` startet alles grün; CI läuft (lint, typecheck, tests); Desktop-Fenster öffnet die Web-App lokal                                       |
| **1 — Backend & Auth**   | Fastify-Grundgerüst, DB-Schema + Migrationen, Register/Login/Passkey/TOTP, Session-Rotation, Geräteverwaltung, WS-Gateway mit Auth-Ticket, Präsenz in Redis, Rate-Limits, CORS/CSRF, Security-Header, Audit-Log | Zwei Clients (Web + Desktop) registrieren, einloggen, sehen Präsenz live; Revoke wirkt sofort; Rate-Limits greifen (Tests)                                |
| **2 — E2EE-Kryptomodul** | `packages/crypto`: Identität, X3DH, Double Ratchet (inkl. Skipped-Keys), Sender Keys, Safety Numbers, Datei-Krypto, IndexedDB-Store + Master-Key (Keychain/PRF/Passphrase)                                      | Testvektoren (Signal-Spec-nahe) grün; Property-/Fuzz-Tests für Ratchet-Invarianten; `docs/PROTOCOL.md` vollständig                                        |
| **3 — Text & Files**     | Envelope-Splitting, Sync-Cursor, Offline-Zustellung, Rich Messaging (Markdown, Code, Threads, Reaktionen, Typing, Receipts), verschlüsselte Uploads via MinIO, Push generisch                                   | E2E-Test: 2 Geräte tauschen verschlüsselte Nachrichten + 1-GB-Datei; **„Grep-Test"**: kein Klartext in DB, Logs, Push-Payload; Reconnect-Sync vollständig |
| **4 — WebRTC & Media**   | LiveKit-Integration, Token-Endpoint, Opus-Profile, RNNoise-Worklet + VAD-Gate, Screen-Share Web (`getDisplayMedia`) **und Desktop-Capture-Bridge (Windows: WGC + WASAPI-Loopback)**, Bitraten-Adaption, Call-UI | 3er-Call stabil (< 150 ms RTT intern), Denoising ≥ 12 dB SNR-Gewinn, Screen-Share 1080p60 Web **und** Desktop mit System-Audio, Opus im Zielprofil        |
| **5 — Ausbau**           | Device-Linking (QR) — **Key-Backup bereits umgesetzt** (PROTOCOL §12), MLS-Umstieg, Sealed Sender, produktiver TURN, Code-Signing, macOS/Linux-Capture, Lasttests & Skalierung                                  | SFrame-Media-E2EE aktiv (SFU sieht Chiffrat — **Phase 4/5a, erreicht**), Lasttest 1 k gleichzeitige WS-Clients, Desktop für 3 Plattformen                 |

---

## 11. Entscheidungen (bestätigt am 2026-11-26)

| #   | Entscheidung    | Ergebnis                                                                                         |
| --- | --------------- | ------------------------------------------------------------------------------------------------ |
| 1   | Backend-Stack   | **Fastify + TypeScript** (ein Sprachstack, geteilte Zod-Schemas)                                 |
| 2   | SFU             | **LiveKit self-hosted** (SFrame-E2EE eingebaut)                                                  |
| 3   | Gruppen-E2EE v1 | **Sender Keys**, MLS als Phase-5-Ausbaupfad                                                      |
| 4   | Frontend        | **Vite + React + Tailwind** (SPA, dunkles UI)                                                    |
| 5   | Zielumgebung v1 | **Lokales Docker Compose** (single node, cloud-fähig konstruiert)                                |
| 6   | Desktop         | **Tauri 2 ab Phase 1**; Annahme: _Windows-first_ (WGC + WASAPI-Loopback), macOS/Linux in Phase 5 |
