# Nexus — E2EE-Protokoll (v1)

> **Status:** implementiert in `packages/crypto` (Phase 2) + SDK-Orchestrierung
> (`packages/sdk`), verifiziert durch Unit-/Integrations-/E2E-Tests (siehe
> [TESTING.md](TESTING.md)); Call-Key/SFrame siehe §11.1.
> **Referenzen:** Signal Double Ratchet Spec, X3DH-Spezifikation (Signal) — Nexus ist
> _inspiriert_ von beiden, verwendet aber **eigene Domänentrennungs-Strings** und ist
> daher **nicht** mit libsignal interoperabel.

Dieses Dokument ist die verbindliche Beschreibung des Draht- und Zustandsformats.
Änderungen an Domänen-Strings, Feldreihenfolgen oder KDFs erfordern eine neue
`version` und einen Eintrag in §13.

---

## 1. Primitive

| Zweck            | Algorithmus                               | Bibliothek                  |
| ---------------- | ----------------------------------------- | --------------------------- |
| Diffie-Hellman   | X25519                                    | `@noble/curves`             |
| Signaturen       | Ed25519                                   | `@noble/curves`             |
| Nachrichten-AEAD | XChaCha20-Poly1305 (24-B-Nonce, 16-B-Tag) | `@noble/ciphers`            |
| Datei-AEAD       | AES-256-GCM (12-B-Nonce)                  | WebCrypto (`crypto.subtle`) |
| KDF (Ratchet)    | HKDF-SHA256                               | `@noble/hashes`             |
| KDF (Ketten)     | HMAC-SHA256                               | `@noble/hashes`             |
| Master-Key       | Argon2id (t=3, m=64 MiB, p=1)             | `@noble/hashes`             |
| Hash             | SHA-256 / SHA-512                         | `@noble/hashes`             |

**Warum noble statt libsodium-WASM:** identische Primitive, aber reines TypeScript —
deterministisch in Node und Browser testbar, kein WASM-Init, kleinere Bundles.
Kein Primitiv ist selbst implementiert.

### Domänentrennung (eingefroren)

| Konstante          | Wert                                   | Verwendung                |
| ------------------ | -------------------------------------- | ------------------------- |
| X3DH-Info          | `NexusX3DH-v1`                         | HKDF-Info und AD-Präfix   |
| X3DH-Salt          | 32 × `0xFF`                            | HKDF-Salt                 |
| Ratchet-RK-Info    | `NexusRatchet-RK-v1`                   | `KDF_RK`                  |
| Chain-Konstanten   | `0x01` (CK), `0x02` (MK)               | `KDF_CK`                  |
| Sender-Key-Kontext | `NexusSenderKeySig-v1`                 | Signatur **und** AAD      |
| Safety-Number      | `NexusSafetyNumber-v1`                 | SHA-512-Präfix            |
| Store-AAD          | `NexusStore-v1\|<key>`                 | Key-Store-Verschlüsselung |
| Datei-AAD          | `NexusFile-v1\|<id>\|<index>\|<total>` | Chunk-AEAD                |
| Fingerprint        | `NexusFingerprint-v1`                  | UI-Kurzform               |

---

## 2. Schlüsselhierarchie

```
Passphrase ─Argon2id─► Master-Key (32 B, nur im Speicher)
                          │
                          └─► EncryptedStore (AES-256-GCM) ─► lokale Ablage:
                                identity/main          (Identität)
                                prekeys/main           (SPK + One-Time-Prekeys)
                                session/<userId:deviceId>
                                senderkey/<groupId>/<epoch>
                                meta/<name>
Pro Gerät:
  Identity: X25519 (DH)  + Ed25519 (Signaturen)   [nie zum Server]
  Signed Prekey: X25519, signiert vom Ed25519-Key  [public]
  One-Time Prekeys: X25519 (Vorrat ≤ 100)          [public]
Pro Kontaktgerät:   Double-Ratchet-Session
Pro Gruppe/Gerät:   Sender-Key-State pro Epoche
Pro Datei:          File-Key (32 B) + Nonce-Prefix (4 B) — nur im E2EE-Kanal
```

**Master-Key-Quellen:** Passphrase (Argon2id) · OS-Keychain (Desktop, Tauri) ·
WebAuthn-PRF (Web). Der Key verlässt das Gerät nicht und wird nicht gespeichert.

---

## 3. X3DH

### Bundle (Server → Sender, public)

```
identityDhPublicKey      X25519 (32 B)
identitySigningPublicKey Ed25519 (32 B)
registrationId           31-Bit-Zahl
signedPrekey { id, publicKey (32 B), signature (64 B) }
oneTimePrekey { id, publicKey } | null
```

### Ablauf

```
Sender:  DH1 = DH(IK_A,  SPK_B)
         DH2 = DH(EK_A,  IK_B)
         DH3 = DH(EK_A,  SPK_B)
         DH4 = DH(EK_A,  OPK_B)            (nur wenn OPK vorhanden)
         SK  = HKDF-SHA256(DH1‖DH2‖DH3‖DH4, salt = 0xFF×32, info = "NexusX3DH-v1", 32 B)
         AD  = "NexusX3DH-v1" ‖ IK_A(dh) ‖ IK_B(dh) ‖ IK_A(sign) ‖ IK_B(sign)
```

**Zwingend:** Die Signatur über `signedPrekey.publicKey` wird **vor** den DH-Schritten
mit `identitySigningPublicKey` geprüft (`invalid_signature`). Damit kann ein
kompromittierter Server kein eigenes SPK unterschieben.

### Initial-Nachricht (Sender → Empfänger, nicht geheim)

```
identityDhPublicKey (32 B) · identitySigningPublicKey (32 B) · ephemeralPublicKey (32 B)
signedPrekeyId · oneTimePrekeyId | null
```

Die Initial-Nachricht wird in den **State der ersten Ratchet-Nachricht eingebettet**
(Phase 3: Envelope-Feld). Der Empfänger lehnt unbekannte/verbrauchte IDs mit
`missing_prekey` ab.

### Empfänger

Der Empfänger wählt `signedPrekey` (per ID) und `oneTimePrekey` (per ID, danach
**sofort löschen** — Einmaligkeitsgarantie) und berechnet dieselben DHs in
gespiegelter Reihenfolge. `AD` enthält beide Identitäts- und beide Signaturschlüssel;
ein manipulierter Signaturschlüssel ändert die AD und lässt den AEAD-Check
fehlschlagen.

---

## 4. Double Ratchet

### Initialisierung

| Rolle             | `DHs`          | `DHr`   | `RK`                              | `CKs`    | `CKr` |
| ----------------- | -------------- | ------- | --------------------------------- | -------- | ----- |
| Initiator (Alice) | frisch erzeugt | `SPK_B` | `KDF_RK(SK, DH(DHs, SPK_B))`.root | `.chain` | —     |
| Responder (Bob)   | `SPK_B`-Paar   | —       | `SK`                              | —        | —     |

Der Responder kann **erst senden**, nachdem er die erste Nachricht verarbeitet hat
(sonst `state_error`) — das ist die Signal-Semantik.

### KDFs

```
KDF_RK(rk, dhOut) = HKDF-SHA256(ikm = dhOut, salt = rk, info = "NexusRatchet-RK-v1", 64 B)
                    → (rootKey' = out[0..32], chainKey = out[32..64])
KDF_CK(ck)        = (ck' = HMAC-SHA256(ck, 0x01), mk = HMAC-SHA256(ck, 0x02))
```

`mk` (32 B) ist der XChaCha20-Poly1305-Key; die Nonce steht im Header.

### Empfangsalgorithmus (Reihenfolge ist bindend)

1. **Skipped-Key-Lookup** für `(header.dh, header.n)`; Treffer wird **gelöscht**.
2. Ist `header.dh ≠ DHr` → `skipMessageKeys(header.pn)` auf der alten Kette,
   dann DH-Ratchet (neue `CKr`, frisches `DHs`, neue `CKs`).
3. `header.n < Nr` und kein Skipped-Key → `replay`.
4. `skipMessageKeys(header.n)` — Limit: `MAX_SKIP = 1000` pro Aufruf,
   `MAX_SKIP_TOTAL = 2000` gespeicherte Keys pro Session (sonst `skipped_limit`).
5. `mk` ableiten, `Nr += 1`, AEAD-Entschlüsselung mit `AD`.

Skipped Keys verfallen nach **7 Tagen** (Pruning bei jedem Encrypt/Decrypt).

### Header-Wire-Format (65 Byte → base64url, 87 Zeichen)

```
version(1) | dh(32) | previousChainLength(4, BE) | messageNumber(4, BE) | nonce(24)
```

### Zustands-Serialisierung

`toState()/fromState()` (JSON mit base64url-Feldern, Zod-validiert) — u. a.
`rootKey`, `dhSelf{pub,sec}`, `dhRemote`, `sendChainKey`, `receiveChainKey`,
Zähler, `associatedData`, `skippedKeys[{dhPublicKey, keys[{n, messageKey, createdAt}]}]`.
Korrupte States werden abgelehnt (`state_error`), nicht „repariert".

---

## 5. Sender Keys (Gruppen)

```
SenderKeyState = { groupId, epoch, chainKey, iteration,
                   signingPublicKey (Ed25519), signingSecretKey | null }
```

- **Distribution** (`toDistribution()`) enthält `chainKey` + `signingPublicKey` und
  wird **verschlüsselt** über die 1:1-Double-Ratchet-Sessions jedes Empfänger-Geräts
  übertragen (Phase 3). Empfänger halten **pro (Gruppe, Sender-Gerät, Epoche)** einen State.
- **Nachrichten** sind wie Ratchet-Nachrichten aufgebaut (gleiche `KDF_CK`), aber
  zusätzlich **signiert**:

```
Signatur/AAD-Kontext = "NexusSenderKeySig-v1" ‖ groupId ‖ epoch(4, BE) ‖ iteration(4, BE)
signiert wird:          Kontext ‖ nonce ‖ ciphertext        (Ed25519, 64 B)
Nachricht:              { version, groupId, epoch, iteration, nonce(24), ciphertext, signature(64) }
```

- **Prüfreihenfolge:** Version → groupId → Epoche (`unknown_epoch`) → Signatur
  (`invalid_signature`) → Skipped-Lookup → Replay-Check → Kette.
- **Epoch-Rotation:** Bei Mitgliedschaftsänderung erzeugt jedes Gerät einen neuen
  Sender Key mit `epoch + 1`; Nachrichten alter Epochen werden abgelehnt.
- `MAX_SKIP`/Pruning wie beim Double Ratchet.

---

## 6. Safety Numbers & Geräteverifikation

```
digest  = SHA-512("NexusSafetyNumber-v1" ‖ min(IK_A,IK_B) ‖ max(IK_A,IK_B))   [Ed25519-Keys]
Ziffern = digest[0..60] % 10          → 12 Gruppen à 5 Ziffern ("12345 67890 …")
```

Symmetrisch, deterministisch, 60 Stellen. QR-Payload:
`nexus-safety:1:<hexA>:<hexB>:<60 digits>` (Keys sortiert). Die Verifikation ist
**manuell** (Vergleich/Scan) — der Server kennt sie nicht.

---

## 7. Dateiverschlüsselung

```
File-Key:     32 B zufällig      Nonce-Prefix: 4 B zufällig      Chunk: 4 MiB
Nonce (12 B) = noncePrefix(4) ‖ chunkIndex(8, BE)
AAD          = "NexusFile-v1|<attachmentId>|<chunkIndex>|<totalChunks>"
Cipher       = AES-256-GCM (WebCrypto)
```

- **Reihenfolge und Vollständigkeit** sind durch AAD erzwungen: vertauschte,
  fremde oder fehlende Chunks schlagen bei der Authentifizierung fehl.
- **File-Key-Encoding** (wird im E2EE-Nachrichtenkanal übertragen):
  `nexus-file-key:1:<base64url(key)>:<base64url(noncePrefix)>`
- Upload-Fluss: Client verschlüsselt lokal → `POST /attachments/init` (presigned
  PUT-URLs) → Chunk-Upload → `POST /attachments/:id/complete` (Server prüft die
  Chunk-**Größen**; der vom Client gemeldete SHA-256 über den Ciphertext wird
  gespeichert und clientseitig abgeglichen) → Key als Nachricht. Der Server sieht
  **nur** Ciphertext-Chunks.
- Thumbnails werden vor dem Upload clientseitig erzeugt und separat verschlüsselt.

---

## 8. Server-Sicht & API

Der Server speichert **ausschließlich** öffentliche Schlüssel und Ciphertext:

| Endpoint                        | Zweck                                                                                     | Limit      |
| ------------------------------- | ----------------------------------------------------------------------------------------- | ---------- |
| `PUT /api/v1/keys/device`       | Identity + SPK + OPK-Vorrat hochladen (idempotent, ≤ 100 OPKs behalten)                   | 30 / 5 min |
| `POST /api/v1/keys/claim`       | Bundles für Zielgeräte anfordern; **verbraucht je OPK atomar** (`FOR UPDATE SKIP LOCKED`) | 120 / min  |
| `GET /api/v1/users/:id/devices` | Geräteliste mit `hasKeys` (Verschlüsselungsplanung)                                       | 120 / min  |

### 8.1 Claim-/Geräte-Autorisierung (OPK-Erschöpfungsschutz)

Ein Claim bzw. der Gerätezugriff auf **fremde** Geräte ist nur erlaubt, wenn der
Requester und der Zielnutzer **aktiv in derselben Konversation** sind
(`conversation_members.left_at IS NULL`). Bloße Mitgliedschaft durch eine
einseitig angelegte DM genügt **nicht** — das Ziel muss in einer gemeinsamen
Konversation bereits **selbst gehandelt** haben (mindestens eine Nachricht mit
`sender_user_id = Zielnutzer`). Eigene Geräte sind immer erlaubt.

Ausnahme Bootstrap: Der **erste** Claim pro (Requester-Gerät → Zielgerät) ist
auch ohne Interaktionsnachweis erlaubt — der Sender braucht das Bundle, bevor
das Ziel je geschrieben hat. Genau dieser erste Claim wird durch ein hartes
**Budget von 5 Claims/Stunde** pro Gerätepaar begrenzt (Redis,
`claim-budget:<requesterDeviceId>:<targetDeviceId>`, TTL 1 h; ein
`claim-first:<…>`-Marker verhindert, dass neue Konversationen das „erste Mal"
zurücksetzen). Überschreitung → `429` mit `Retry-After`. Weitere Claims nach dem
ersten erfordern den Interaktionsnachweis (`403` sonst).

Der Server prüft **Längen und Format** (32/64 Byte base64url), aber **keine
Kryptografie** — die Signaturprüfung liegt vollständig beim Client.

### 8.2 Admin-API-DTOs (Händler)

Die Admin-API unter `/api/v1/admin` ist **kein** Client-Protokoll: Sie wird nur
vom lokalen Manager mit `Authorization: Bearer <MANAGER_TOKEN>` aufgerufen
(Token ≥ 32 Byte, base64; konstanter Vergleich; `401 manager_unauthorized`).

```ts
AdminUser = {
  id: string; handle: string; displayName: string;
  isAdmin: boolean; isDisabled: boolean;
  createdAt: string; lastSeenAt: string | null;
}

AdminStats = {
  users: number; disabledUsers: number; conversations: number;
  messages: number; activeSessions: number;
  storageBytes: number | null;   // Summe abgeschlossener Attachment-Bytes
}

AdminUsersResponse = { users: AdminUser[]; nextCursor: string | null }
AdminUserResponse  = { user: AdminUser }
AdminSettings      = { registrationOpen: boolean }

AdminAuditEntry = {
  id: number; action: string;
  actorUserId: string | null; actorHandle: string | null;
  target: string | null; ip: string | null;
  meta: Record<string, unknown> | null; createdAt: string;
}

AdminAuditResponse = {
  entries: AdminAuditEntry[];
  nextBefore: number | null;   // ID des letzten Eintrags, wenn ältere existieren
}
```

| Request | Body | Antwort |
| ------- | ---- | ------- |
| `GET /admin/stats` | – | `200 AdminStats` |
| `GET /admin/audit?limit=50&before=&action=&actorUserId=&target=&from=&to=` | – | `200 AdminAuditResponse` |
| `GET /admin/users?query=&limit=50&cursor=` | – | `200 AdminUsersResponse` |
| `POST /admin/users` | `{ handle, password, displayName?, isAdmin? }` | `200 { user }` |
| `PATCH /admin/users/:id` | `{ displayName?, isAdmin?, isDisabled? }` | `200 { user }` |
| `POST /admin/users/:id/password` | `{ password, revokePasskeys? }` | `200 { ok, revokedSessions, revokedPasskeys }` |
| `POST /admin/users/:id/revoke-sessions` | – | `200 { revoked: number }` |
| `GET /admin/settings` | – | `200 AdminSettings` |
| `PATCH /admin/settings` | `{ registrationOpen }` | `200 AdminSettings` |

`GET /admin/audit` liefert Audit-Einträge **neueste zuerst**. `limit` ist
1–200 (Default 50); `before` ist eine exklusive Audit-ID für Keyset-Pagination
und wird als `nextBefore` zurückgegeben, solange weitere Einträge existieren
können. `action` matcht exakt (`user.login`) oder als Präfix mit `*`
(`session.*`). `actorUserId` filtert exakt, `target` als case-insensitiver
Teilstring, `from`/`to` als ISO-Zeitstempel (inklusive). `meta` wird nur
durchgereicht, nie interpretiert oder um Secrets ergänzt.

Fehlercodes: `manager_unauthorized` (401), `registration_closed` (403),
`account_disabled` (403), `weak_password` (400), `not_found` (404),
`conflict` (409). Die Admin-Routen sind auf 120 Requests/Minute begrenzt.
Ein Passwort-Reset beendet immer alle Sessions/Geräte des Nutzers;
`revokePasskeys: true` löscht zusätzlich alle WebAuthn-Credentials.

---

## 9. Verifikation

- `packages/crypto/test/*` — 73 Tests: Primitive, X3DH (inkl. Signaturfälschung,
  OPK-Verbrauch), Double Ratchet (Ping-Pong, Out-of-order, Replay, Tamper,
  Skipped-Limit, Persistenz, Header-Wire-Format), Sender Keys (Epochs, Signaturen,
  Replay), Safety Numbers, Datei-Krypto (Reihenfolge, AAD, Manipulation),
  Key-Store (falscher Master-Key, AAD-Bindung, IndexedDB), E2E (30 Nachrichten
  mit Persistenz + „Server sieht keinen Klartext").
- `packages/sdk/test/*` — inkl. `NexusE2EE` (Multi-Device, Plaintext-Cache,
  OPK-Reihenfolge) und **Call-Key/SFrame** (Erzeugung, Commit, Broadcast,
  Owner-Bindung, Entry-Limit, TTL-Cap).
- `apps/api/test/integration` — Server-Roundtrip: Upload → Claim (5 OPKs, dann
  erschöpft) → **echte X3DH-Session** aus den Serverdaten. E2E (Playwright) prüft
  Chat, Call, Mute und Screen-Share inkl. SFrame-Badge (siehe `docs/TESTING.md`).
- TOTP (RFC 6238) wird separat in `apps/api/test/unit/totp.test.ts` gegen die
  offiziellen Testvektoren geprüft.

---

## 10. Grenzen & Nicht-Ziele (v1)

- **Kein XEdDSA:** DH- und Signaturschlüssel sind getrennt (zwei Keys pro Gerät).
- **Kein MLS:** Gruppen nutzen Sender Keys; MLS ist der Phase-5-Pfad (§6.1 Architektur).
- **Keine Post-Quantum-Verfahren.**
- **Metadaten:** Der Server kennt Kommunikationspartner, Zeitpunkte und Größen;
  Sealed Sender ist nicht implementiert.
- **Speicher-Hygiene:** JavaScript kann Schlüsselmaterial nicht zuverlässig
  überschreiben; Message-Keys werden nach Gebrauch aus dem State entfernt, eine
  forensische Analyse des Prozessspeichers bleibt jedoch möglich.
- **Kein Schutz gegen kompromittierte Endgeräte** (Malware/Keylogger).

---

## 11. Nachrichten-Payload (Inhalt des Ciphertexts)

Der Server sieht **nur** Envelope-Container. Der entschlüsselte Inhalt ist ein
JSON-Objekt mit einem `type`-Diskriminator (Client-Vertrag):

| `type`             | Inhalt                                                                  | Server-`kind` |
| ------------------ | ----------------------------------------------------------------------- | ------------- |
| `text`             | `body`, optional `replyTo`, `clientId`, `sentAt`                        | `text`        |
| `file`             | `caption`, `attachments[{ id, key, name, mime, size, chunkCount }]`     | `file`        |
| `reaction`         | `targetMessageId`, `emoji`, `action: add\|remove`                       | `reaction`    |
| `edit` / `delete`  | `targetMessageId`, neuer `body`                                         | `control`     |
| `key_distribution` | `groupId`, `epoch`, `distribution{ chainKey, signingPublicKey }`        | `control`     |
| `call_key`         | `key` (32 B base64url), `epoch`, `ownerUserId`, `expiresAt`, `rotation` | `control`     |

Regeln:

- `envelope.header`/`envelope.ciphertext` = geräteweise Double-Ratchet-Nachricht.
- `envelope.groupPayload` = vollständige Sender-Key-Nachricht als
  `base64url(JSON)`. **Genau eines von beiden** ist gesetzt.
- `clientId` (UUID) liegt zusätzlich als Klartext-Metadaten am Request und im
  Payload — sie dient der Idempotenz (`(senderDeviceId, clientId)` ist unique).
- Anhänge werden über `attachmentIds` (Klartext) mit der Nachricht verknüpft;
  das ist der einzige bewusste Metadaten-Kompromiss für Download-Autorisierung.
- **Sync-Kopien** für eigene Zweitgeräte sind normale Envelopes an die eigenen
  Geräte-IDs (Self-Session).
- Live-Zustellung läuft über WS (`msg.new` mit dem Envelope des jeweiligen
  Geräts); verpasste Nachrichten holt der Client per Cursor (`after=<seq>`).
  Der Server hält keinen Gerätezustand.

### 11.1 Call-Key / SFrame (Sprach-/Video-Call)

Der SFrame-Schlüssel für Medien-E2EE wird **ausschließlich im E2EE-Ciphertext**
verteilt — geräteweise (Double Ratchet) oder als Gruppen-Sender-Key-Nachricht.
Der äußere Server-`kind` ist `control`; der SFU sieht nur SFrame-Chiffrat.

```json
{
  "type": "call_key",
  "key": "<base64url, exakt 32 Byte>",
  "epoch": 0,
  "ownerUserId": "<uuid des Erzeugers (== message.senderUserId)>",
  "expiresAt": 1760000000000,
  "rotation": 0,
  "clientId": "<uuid>",
  "sentAt": 1759996400000
}
```

Felddefinitionen: `key` = 32 zufällige Bytes base64url; `epoch` = `conversation.keyEpoch`
(int ≥ 0); `ownerUserId` = UUID des Senders; `expiresAt` = Ablauf in ms seit Epoche
(TTL ≤ **24 h**); `rotation` = int ≥ 0 bis `MAX_CALL_KEY_ROTATION` (**1 000 000**)
(Revoke-/Owner-Leave-Rekey).

- **Gültigkeit/Auswahl:** Nur `expiresAt > now` und `epoch === conversation.keyEpoch`
  zählen; pro (Konversation, Epoche) höchstens **32 Owner**. Bei mehreren gültigen
  Keys gewinnt die **höchste `rotation`**; bei gleicher Rotation deterministisch
  der **lexikografisch niedrigste `ownerUserId`**.
- **Rotation:** Ein reiner **Call-Leave/Owner-Leave** erhöht nur die `rotation`
  (neuer Call-Key, gleiche Epoche). Die **`keyEpoch`** ändert sich ausschließlich
  bei **Membership-Änderungen** (Mitglied hinzufügen/entfernen) bzw. **Device-/
  Session-Widerruf**; dieser entfernt das Gerät zusätzlich per
  `removeParticipant` aus laufenden Calls, und Clients erzeugen danach einen
  neuen Call-Key (nächste Rotation). **Eingehend** wird jede `rotation` über der
  bisher bekannten bis zum Cap akzeptiert (kein `knownMax+1`-Fenster): ein neues
  Gerät ohne Historie muss einen Owner-Broadcast mit z. B. Rotation 5 adoptieren
  können. Höhere Rotation als der Cap → `undecryptable`. **P3
  (Rotation-Preemption/Cap):** Ein Mitglied kann mit `rotation = knownMax+1 … Cap`
  die Auswahl übernehmen — kein Vertraulichkeitsgewinn (Shared Key, Owner-Bindung,
  Cap). `rotation = 1 000 000` blockiert weitere Rekeys bis zum Epoch-/Key-Wechsel
  (DoS durch ein Mitglied, kein Außenangriff).
- **Agreement:** Die Teilnehmer sortieren die User-IDs; Rang × **1,5 s** Wartezeit
  bestimmt den Owner (niedrigster Rang zuerst). Der Owner erzeugt den Key und
  **broadcastet** ihn, sobald ein `ParticipantConnected` eintrifft. Late-Join oder
  ein neues Gerät erhält den Re-Broadcast (gleicher Key/`rotation`) und adoptiert
  ihn (kein Join-Rekey). Verlässt ein Mitglied den **Call** (Leave), wird ein
  **neuer Key** mit erhöhter `rotation` (gleiche Epoche) erzeugt; wird ein Mitglied
  aus der **Konversation entfernt** (Kick) oder ein Gerät widerrufen, ändert sich
  zusätzlich die `keyEpoch` und das Gerät wird per `removeParticipant` entfernt.
- **Keyring & Rotations-Index:** Der SFrame-Worker nutzt `ExternalE2EEKeyProvider`
  mit `keyringSize: 16`. Jede Rotation belegt den Slot **`rotation mod 16`**; der
  Frame-Trailer trägt den Key-Index, und Empfänger entschlüsseln mit dem passenden
  Slot. Dadurch bleiben **In-Flight-Frames der vorherigen Generation** beim Rekey
  lesbar — ohne Dual-Worker und ohne unverschlüsselten Fallback. P3-Grenzen: Nach
  16 Rotationen überschreibt ein Slot den ältesten Key (praktisch nur im
  Grace-Fenster relevant); ein **Epoch-Wechsel** beginnt einen eigenen
  Rotationsraum, kann aber denselben Slot belegen (Kollision erst bei ≥ 16
  Rotationen der alten Epoche); der Worker hält bis zu 16 Keys bis `disconnect()`.
- **Owner-Bindung:** `ownerUserId` muss exakt `message.senderUserId` sein; der Key
  muss 32 Byte base64url, `epoch`/`rotation` ganzzahlig (≥ 0, `rotation` ≤ Cap) und
  die äußere Nachricht `control` sein. Verstöße (Spoof, falsche Länge, Nicht-Control,
  `expiresAt` > 24 h, `rotation` > Cap) führen zu `undecryptable` (fail closed, kein
  Throw nach außen).
- **Commit/Lifecycle:** Ein selbst erzeugter Key wird erst **nach erfolgreichem
  Senden** lokal übernommen (`encryptCallKey` → `commitCallKey`); bei Sendefehler
  kein Commit. `clearCallKeys(conversationId)` entfernt RAM-Keys **und** die
  `call_key`-Einträge im (verschlüsselten) Plaintext-Cache, damit ein Key nicht
  nach Reload rematerialisiert; Aufruf im Teardown (endCall, unerwarteter
  Disconnect, Unmount, Connect-Fehler). Beim Start/Rekey wird bewusst nicht
  gecleart (Clear-Race; Force-New überschreibt den Key pro Owner). `lock()` verwirft
  alle Call-Keys. Eingehende Keys werden beim Decrypt (auch aus dem Plaintext-Cache
  nach Reload) sofort übernommen.
- **Threat Model:** Der Call-Key ist ein **Shared Secret** — jedes
  Konversationsmitglied kann ihn besitzen und weitergeben; SFrame schützt gegen
  Mitlesen durch den SFU/Transport, nicht gegen böswillige Mitglieder. Restgrenzen:
  Ein **brandneues Gerät ohne Historie** adoptiert den **laufenden** Call-Key per
  Owner-Broadcast (eingehende Rotation > knownMax bis Cap); ohne den
  Verlaufsteil eines **Key-Backups** (§12) bzw. Device-Linking (Phase 5) fehlt ihm
  nur **alter Verlauf/alte Medien**, nicht der laufende Call. Der Kick ist
  **best effort** und ein bereits ausgestelltes LiveKit-Token gilt bis zu seiner
  TTL (max. 3600 s).

## 12. Key-Backup & Geräte-Umzug

Ein Nutzer kann auf Gerät A eine **verschlüsselte Backup-Datei** erzeugen und auf
Gerät B (neue E2EE-Identität, neuer Master-Key/Salt) einspielen. Danach ist der
**zuletzt gecachte Verlauf** lesbar: Text-Payloads (Plaintext-Cache, max. 2.000) und
Gruppen-Sender-Keys. Der Server ist **nicht beteiligt** —
die Datei verlässt das Gerät nur über einen vom Nutzer gewählten Kanal; der
Krypto-Code hat keine Netzwerk- oder Dateisystem-API (String rein/raus).

### 12.1 Format

JSON `{ "header": …, "data": … }`:

```json
{
  "header": {
    "format": "nexus-keybackup",
    "version": 2,
    "createdAt": 1760000000000,
    "kdf": { "name": "argon2id", "t": 3, "m": 65536, "p": 1, "salt": "<base64, 16 B>" },
    "cipher": "aes-256-gcm",
    "iv": "<base64, 12 B>"
  },
  "data": "<base64(AES-256-GCM-Ciphertext)>"
}
```

- `KEY_BACKUP_FORMAT = 'nexus-keybackup'`, `KEY_BACKUP_VERSION = 2`,
  `KEY_BACKUP_AAD = 'nexus-keybackup:v2'` (Format-/Versions-Tag). Die GCM-AAD ist
  der **vollständige kanonische Header** (UTF-8, exakt diese Reihenfolge):
  `format:version:createdAt:kdf.name:kdf.t:kdf.m:kdf.p:kdf.salt:cipher:iv`
  (Werte wie im Header, Salt/IV base64). Damit sind auch `createdAt`, KDF-Parameter,
  Salt und IV authentifiziert; jede Abweichung → `authentication_failed`. Strukturell
  unbekannte Header (Format/Version/Cipher/KDF-Name, fehlende Felder) → `state_error`.
  **Version 2** ist die erste ausgelieferte Fassung: v1-Zwischenstände aus der
  Entwicklung (AAD nur mit Format/Version) sind **nicht kompatibel** und werden
  mit `state_error` abgelehnt.
- KDF: **Argon2id** mit zufälligem Salt (16 B pro Backup), Default `t=3`,
  `m=65536 KiB` (64 MiB), `p=1`; 32-Byte-Key. Beim Öffnen gelten harte Caps
  **`t ∈ [1,10]`**, **`m ∈ [8192,262144]` KiB** (max. 256 MiB), **`p ∈ [1,4]`** —
  sonst `state_error` (kein lokaler Freeze durch manipulierten Header). Cipher:
  **AES-256-GCM**, zufälliger 12-Byte-IV pro Backup.
- Passphrase: mindestens **12 Zeichen** (`MIN_PASSPHRASE_LENGTH`), sonst
  `invalid_key`.
- Nutzlast: `entries` als JSON-Objekt, UTF-8, hart auf **64 MiB** begrenzt
  (`invalid_message`).

### 12.2 Inhalt & Restore-Semantik

- Enthalten sind ausschließlich `plaintext/` (entschlüsselter Verlaufs-Cache) und
  `senderkey/` (Gruppen-Sender-Keys).
- **Wiederherstellbarer 1:1-Verlauf = Plaintext-Cache**, begrenzt auf die letzten
  **2.000 Nachrichten** (`DEFAULT_PLAINTEXT_CACHE_LIMIT`). Ältere, nicht mehr
  gecachte 1:1-Nachrichten lassen sich auf einem neuen Gerät **nicht**
  rekonstruieren (der Ciphertext allein genügt ohne alte Ratchet-Keys nicht).
  **Gruppenverlauf** ist über die importierten Sender-Key-Epochen (`senderkey/`)
  lesbar, solange die passende Epoche im Backup liegt.
- **Keine `session/`-Einträge.** Double-Ratchet-Sessions sind an das **eigene
  Gerät** gebunden: `session/<peerDeviceId>` enthält den Ratchet-State von Gerät A,
  aber nicht Gerät Bs `deviceId`/Prekey. Würde B ihn übernehmen, sendete es ohne
  `prekeyMessage`; der Peer hätte keine Session für B und könnte neue DMs nicht
  entschlüsseln (Prekey-Regression). Gerät B baut daher beim ersten Senden frische
  X3DH-Sessions **mit Prekey** auf. Der **1:1-Verlauf bleibt trotzdem lesbar**, weil
  die entschlüsselten Payloads aus dem Plaintext-Cache kommen.
- **Bewusst nicht** enthalten: `identity/`, `prekeys/`, `meta/`. Gerät B erzeugt
  eine eigene E2EE-Identität; das Backup überträgt Verlauf, nicht Identität (die
  alte Identität weiterzuverwenden würde die Safety Number entwerten).
- Restore **füllt Lücken** (`overwrite: false`): bereits vorhandene Cache-/Sender-
  Key-Einträge werden übersprungen, nie auf einen älteren Stand zurückgesetzt.
  Maximal **20 000 Einträge** und **64 MiB** Gesamt-JSON pro Import
  (`invalid_message`).
- Die SDK-Whitelist prüft **jeden** Schlüssel vor dem Schreiben; ein einziger
  fremder Prefix lässt den gesamten Import mit `invalid_message` scheitern
  (fail closed, nichts wird geschrieben).
- Nach dem Import werden RAM-Caches invalidiert, damit neue Cache-Einträge aus
  dem Store gelesen werden.

### 12.3 Grenzen (P3)

- **Passphrase-Verlust = kein Backup**: Es gibt keine Recovery und keinen
  Serveranteil; die Datei ist nur mit der Passphrase lesbar.
- Die Backup-Datei ist eine **Offline-Angriffsfläche**: Wer sie erbeutet, kann
  die Passphrase offline brute-forcen. Argon2id (64 MiB, t=3) erhöht die Kosten,
  ersetzt aber keine starke Passphrase — Aufbewahrung wie ein Passwort.
- Nach einem Umzug sollte die **alte Geräte-Session zurückgesetzt** (Gerät
  widerrufen) werden; das Backup ersetzt keinen Geräte-Widerruf.
- Der Server sieht vom Backup **nichts** (kein Upload, keine Metadaten).

### 12.4 Kurzlebiger Key-Transfer zwischen eigenen Geräten

Für den direkten Umzug **ohne Datei** kann Gerät A das bereits nach §12.1
verschlüsselte Backup über einen kurzlebigen Relay ablegen. Das
Backup-Passwort ist ein **clientseitig erzeugtes Zufallsgeheimnis** und wird
im QR-Code/Code an Gerät B übertragen — es verlässt das Gerät **nie** in
Richtung Server. Der Server sieht ausschließlich den opaken Ciphertext-Blob.

| Methode | Pfad | Antwort | Bedeutung |
| --- | --- | --- | --- |
| POST | `/api/v1/me/key-transfer` | `201 { id, expiresAt }` | Blob ablegen (Body `{ payload }`, max. 2 MiB) |
| GET | `/api/v1/me/key-transfer/:id` | `200 { payload, expiresAt }` | einmalig abholen; zweiter Abruf/abgelaufen → `404` |
| DELETE | `/api/v1/me/key-transfer/:id` | `200 { ok: true }` | Eintrag löschen (auch nach Verbrauch) |

- TTL **10 Minuten**, pro Nutzer höchstens **3 offene** Transfers (ältere
  offene/abgelaufene werden beim Anlegen verworfen).
- Strikte Eigentümerbindung: fremde IDs liefern `404`; ein Consume setzt
  atomar `consumedAt` (genau einmal).
- `payload` wird **niemals** geloggt oder in Audit-Metadaten geschrieben;
  Audit nur `key_transfer.created` / `key_transfer.consumed` mit der ID.
- Abgelaufene Einträge werden lazy beim Anlegen/Zugriff gelöscht (kein Cron).

„Alle anderen Geräte abmelden“: `POST /api/v1/auth/sessions/revoke-others`
widerruft alle aktiven Sessions außer der aktuellen (`{ revoked: n }`), wirft
deren Geräte aus laufenden Calls (Epoch-Rotation) und auditiert
`session.revoked_others` mit der Anzahl.

## 13. Versionierung

`PROTOCOL_VERSION = 1`. Wire-Objekte tragen `version: 1` (Ratchet-Header,
Sender-Key-Nachrichten, States, File-Key). Abwärtskompatible Erweiterungen sind
additiv; inkompatible Änderungen (neue Domänen-Strings, geänderte Reihenfolgen,
neue KDFs) erfordern Version 2 **plus** eine Übergangsregel, weil alte
Nachrichten sonst unlesbar werden.

## 14. Anruf-Signalisierung & Web Push (REST + WS)

Die Klingel-Signalisierung ist **orthogonal zur E2EE**: Sie transportiert nur
Metadaten (wer ruft in welcher Konversation an). Der Medienstrom wird wie bisher
über LiveKit aufgebaut (`POST /api/v1/rtc/token`).

### 14.1 REST

Alle Routen benötigen `Authorization: Bearer <accessToken>` und prüfen die
Konversationsmitgliedschaft.

| Methode | Pfad | Antwort | Bedeutung |
| --- | --- | --- | --- |
| POST | `/api/v1/conversations/:conversationId/calls/invite` | `201 { call }` | Klingeln starten; `409`, wenn in der Konversation bereits ein Anruf klingelt/läuft |
| POST | `/api/v1/calls/:callId/answer` | `200 { call }` | Anruf annehmen (`ringing → active`) |
| POST | `/api/v1/calls/:callId/decline` | `200 { call }` | Ablehnen (`ringing → declined`) |
| POST | `/api/v1/calls/:callId/end` | `200 { call }` | Beenden; optional `{ "reason": "hangup" }` |
| GET | `/api/v1/calls?limit=50&before=<ISO>` | `200 { calls: [...] }` | Historie des Nutzers, neueste zuerst |

`call`-DTO:

```json
{
  "id": "uuid",
  "conversationId": "uuid",
  "state": "ringing | active | ended | missed | declined",
  "initiatorUserId": "uuid",
  "initiatorName": "Alice",
  "startedAt": "2026-01-01T00:00:00.000Z",
  "answeredAt": null,
  "endedAt": null,
  "endReason": null
}
```

Ein klingelnder Anruf wird nach **60 s** ohne Antwort `missed`. Die Prüfung
läuft lazy bei jedem Read/Action und zusätzlich als leichter Sweep im
API-Prozess (kein separater Cron-Dienst). Ein bereits beendeter Anruf kann
nicht erneut beendet werden (`409`).

### 14.2 WebSocket-Events (Server → Client)

Zustellung an alle Verbindungen der aktiven Konversationsmitglieder — **außer**
dem Initiator-Gerät. Andere Geräte des Initiators erhalten die Events (Sync).

```json
{ "type": "call.invite",  "call": { /* call-DTO */ } }
{ "type": "call.updated", "call": { /* call-DTO */ } }
{ "type": "call.ended",   "callId": "uuid", "reason": "declined|hangup|timeout|..." }
```

`call.invite` folgt direkt auf den Invite, `call.updated` auf jeden
Zustandswechsel (u. a. `active`, `missed`), `call.ended` zusätzlich beim Ende
mit dem Grund.

### 14.3 Web Push

| Methode | Pfad | Antwort |
| --- | --- | --- |
| GET | `/api/v1/push/public-key` | `200 { publicKey }` |
| POST | `/api/v1/push/subscribe` | `201 { ok: true }` |
| DELETE | `/api/v1/push/subscribe` | `200 { ok: true }` |

`POST`-Body: `{ endpoint, keys: { p256dh, auth }, userAgent? }`; `DELETE`-Body:
`{ endpoint }`. VAPID-Keys kommen aus `NEXUS_VAPID_PUBLIC_KEY`,
`NEXUS_VAPID_PRIVATE_KEY`, `NEXUS_VAPID_SUBJECT`; fehlen sie, erzeugt der
Server sie beim Start einmalig und legt sie in `app_settings` ab (keine Keys in
Logs). Ist `web-push` nicht verfügbar oder die Konfiguration unvollständig,
antworten die Push-Routen mit `503 service_unavailable`; der Rest der API bleibt
funktionsfähig.

Bei `call.invite` sendet der Server an alle Push-Abonnements der übrigen
Mitglieder (nicht an den Initiator):

```json
{
  "title": "Eingehender Anruf",
  "body": "<Konversationstitel oder 'Neuer Anruf'>",
  "tag": "call-<callId>",
  "data": { "type": "call", "callId": "uuid", "conversationId": "uuid" }
}
```

Antwortet der Push-Dienst mit `404`/`410`, wird die Subscription gelöscht.

### 14.4 Neues Gerät (Sicherheits-Hinweis)

Meldet sich ein Nutzer von einem **neuen Gerät** an (neue
`x-nexus-device-install`-ID bzw. neues Gerät laut Name+Plattform), informiert
der Server die **übrigen aktiven Geräte/Sitzungen** des Nutzers — per WS und
(sofern konfiguriert) Web Push. Das ist **nur eine Meldung**, keine Bestätigung
und keine Blockade (kein Lockout-Risiko). Reine Token-Refreshes/Reloads
derselben Install-ID erzeugen kein Event; das neue Gerät selbst erhält keines.

```json
{
  "type": "device.new",
  "deviceId": "uuid",
  "name": "Firefox auf Laptop",
  "platform": "web",
  "at": "2026-01-01T00:00:00.000Z"
}
```

Web-Push-Payload an die übrigen Abonnements:

```json
{
  "title": "Neues Gerät angemeldet",
  "body": "<Gerätename> (<Plattform>)",
  "tag": "device-<deviceId>",
  "data": { "type": "device" }
}
```

Zusätzlich wird `device.new_login` auditiert (nur Geräte-Metadaten, keine
Secrets). Fehler bei WS/Push blockieren den Login nicht.

## 15. Chat-Organisation: Pins, Favoriten, Archiv

Reine Metadaten-Funktionen: Der Server speichert nur IDs und Zeitstempel,
niemals Nachrichteninhalte. Alle Routen benoetigen ein Bearer-Token und pruefen
die aktive Konversationsmitgliedschaft (`403` sonst).

### 15.1 Pins

| Methode | Pfad | Antwort | Bedeutung |
| --- | --- | --- | --- |
| GET | `/api/v1/conversations/:id/pins` | `200 { pins: [{ messageId, pinnedByUserId, createdAt }] }` | Pins der Konversation, neueste zuerst |
| PUT | `/api/v1/conversations/:id/pins/:messageId` | `200 { pinned: true }` | idempotent anpinnen |
| DELETE | `/api/v1/conversations/:id/pins/:messageId` | `200 { pinned: false }` | idempotent loesen |

Die Nachricht muss zur Konversation gehoeren (`404` sonst). Beim Anpinnen wird
`conversation.pin.added` / `conversation.pin.removed` nur bei tatsaechlicher
Aenderung auditiert (nur `conversationId` + `messageId`). Aenderungen werden als
WS-Event an alle aktiven Mitglieder verteilt:

```json
{ "type": "conversation.pins.updated", "conversationId": "uuid", "messageId": "uuid", "pinned": true }
```

### 15.2 Favoriten & Archiv

| Methode | Pfad | Antwort | Bedeutung |
| --- | --- | --- | --- |
| PUT | `/api/v1/conversations/:id/favorite` | `200 { favorite: true }` | Favorit setzen (idempotent) |
| DELETE | `/api/v1/conversations/:id/favorite` | `200 { favorite: false }` | Favorit entfernen |
| PUT | `/api/v1/conversations/:id/archive` | `200 { archived: true }` | fuer den Nutzer archivieren |
| DELETE | `/api/v1/conversations/:id/archive` | `200 { archived: false }` | wiederherstellen |

Favorit und Archiv sind **pro Nutzer/Konversation** getrennt. `GET
/api/v1/conversations` liefert im `conversation`-DTO zusaetzlich `favorite` und
`archived`; archivierte Konversationen sind standardmaessig ausgeblendet und nur
mit `?includeArchived=true` enthalten. Archivieren loescht keine Nachrichten.
