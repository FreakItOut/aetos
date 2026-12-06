# ADR 0001 — E2EE-Modell und Sender-Keys

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `packages/crypto`, `packages/protocol`, `apps/web/src/e2ee`,
  `apps/api` (Envelope-Persistenz)

## Kontext

Der Server ist _honest-but-curious_: Er darf Klartext, private Schlüssel und
Datei-Keys nie sehen, wohl aber Metadaten (wer wann mit wem). Gefordert sind
1:1-Nachrichten, Gruppen und Dateien mit Forward Secrecy sowie Multi-Device
(jedes Gerät eine eigene E2EE-Identität). Gruppen brauchen einen Pfad, der
nicht für jedes Empfänger-Gerät einen eigenen Ciphertext erzeugt.

## Entscheidung

1. **1:1 — X3DH + Double Ratchet, pro Gerätepaar.** Eine DM mit zwei Geräten
   je Nutzer ergibt vier Ratchet-Sessions; der Sender erzeugt ein Envelope pro
   fremdem Gerät plus ein Sync-Envelope pro eigenem weiteren Gerät.
2. **Gruppen — Sender Keys (Signal-Stil), epoch-basiert.** Jedes Mitglied hält
   pro `(Gruppe, Sender-Gerät, Epoch)` eine Chain- und Signature-Key-Kette. Die
   Verteilung läuft als normale E2EE-`control`-Nachricht über die bestehenden
   1:1-Sessions; Nachrichten selbst werden mit dem **eigenen** Sender-Key
   verschlüsselt und signiert (ein Ciphertext für alle).
3. **Epochenwechsel** bei Membership-Change und bei Device-/Session-Widerruf
   (`keyEpoch` serverseitig erhöht); Clients behandeln `epoch.new` als
   Neuaushandlung beim nächsten Senden.
4. **Primitive:** `@noble/curves` (X25519, Ed25519), `@noble/ciphers`
   (XChaCha20-Poly1305), `@noble/hashes` (HKDF, HMAC, Argon2id) und WebCrypto
   AES-256-GCM für Dateien. Kein Primitiv ist selbst implementiert.
5. **Server sieht nur Hüllen:** `messages` + `message_envelopes`
   (`recipient_device_id = NULL` steht für den gemeinsamen
   Gruppen-Ciphertext). Reaktionen sind verschlüsselte Nachrichten, keine
   Server-Tabelle.

## Folgen

- **Positiv:** Kein Server-Klartext, per-Gerät Forward Secrecy, ein Ciphertext
  pro Gruppen-Nachricht, Multi-Device ohne Sonderweg.
- **Negativ:** Sender-Key-Verteilung kostet zusätzliche `control`-Nachrichten;
  ein neues Gerät ohne Key-Backup kann alten Verlauf nicht lesen.
- **Risiko:** Sender Keys sind kein Gruppen-PCS. Ein kompromittiertes Mitglied
  kann bis zur nächsten Epoche weiter signieren. Akzeptiert für v1; MLS ist der
  dokumentierte Ausbaupfad (`e2ee_mode = 'mls'`).
- **Testpflicht:** Klartext darf in `message_envelopes` nie auftauchen — der
  E2E prüft das per DB-Gegenprobe.

## Alternativen

- **MLS (RFC 9420) sofort:** stärkere Gruppen-PCS, aber WASM-Komplexität,
  KeyPackage-Infrastruktur und ein großer Client-Umbau. Vertagt.
- **Ein Ciphertext pro Gerät auch in Gruppen:** einfach, skaliert aber linear
  mit der Gruppengröße mal Gerätezahl. Verworfen.
- **libsodium-WASM:** gleichwertige Primitive, aber WASM-Init und
  Nichtdeterminismus in Node-Tests. Verworfen zugunsten von noble.
