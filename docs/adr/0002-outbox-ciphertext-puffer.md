# ADR 0002 — Outbox als Ciphertext-Puffer

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `apps/web/src/lib/outbox.ts`, `apps/web/src/lib/outboxQueue.ts`,
  `apps/web/src/hooks/useConversationOutbox.ts`

## Kontext

Auf Mobilgeräten und in instabilen Netzen brechen Verbindungen mitten im Senden
ab. Der Nutzer erwartet, dass seine Nachricht nicht verloren geht und in der
richtigen Reihenfolge ankommt. Gleichzeitig darf ein persistenter Puffer das
E2EE-Versprechen nicht untergraben: Nach einem Reload liegt der Klartext nicht
mehr im React-State, und ein lokaler Speicher voller Klartext wäre ein
zusätzliches Angriffsziel.

## Entscheidung

1. **Persistiert werden ausschließlich fertig verschlüsselte
   `SendMessageRequest`s** (Envelopes, base64url-Ciphertext) in IndexedDB
   (`nexus-outbox`, Store `entries`, `keyPath: clientId`). Kein Klartext, keine
   privaten Schlüssel.
2. **Ein Eintrag = kleinste sendbare Einheit:** `clientId` + Konversation +
   1–2 Requests (bei Gruppen optional erst Key-Distribution, dann Inhalt).
   Der Server dedupliziert über `clientId`, ein Wiederholen erzeugt also keine
   Doppel-Nachricht.
3. **Fehlerklassifikation:** Netzwerk, `5xx`, `408`, `425`, `429` und `401`
   gelten als `transient` (Retry mit Backoff `5 s → 15 s → 60 s → 300 s`),
   alle übrigen `4xx` als `terminal` („Nicht gesendet"). Nach
   `OUTBOX_MAX_ATTEMPTS = 10` gilt ein Eintrag als erschöpft.
4. **Reihenfolge:** Innerhalb einer Konversation blockiert ein älterer, nicht
   erschöpfter Inhaltseintrag den jüngeren (`hasEarlierPendingEntry`). Die
   Zeitstempel sind streng monoton (`nextOutboxTimestamp`), damit auch mehrere
   Nachrichten in derselben Millisekunde sortierbar bleiben.
5. **In-Memory-Fallback:** Ohne IndexedDB (privater Modus) arbeitet die Outbox
   im Speicher weiter; sie überlebt dann bewusst keinen Reload.

## Folgen

- **Positiv:** Kein Nachrichtenverlust bei Verbindungsabbruch; Reihenfolge
  bleibt erhalten; der Puffer enthält nur Chiffrat.
- **Positiv:** Der Klartext verschwindet nach Reload — konsistent mit dem
  E2EE-Modell und der Auto-Lock-Semantik.
- **Negativ:** Der Nutzer sieht nach einem Reload keine Vorschau der wartenden
  Nachricht mehr; Status ist nur „wartet auf Verbindung".
- **Negativ:** Ein `terminal`-Fehler erfordert eine bewusste Aktion des
  Nutzers („Erneut senden"), kein automatisches Wiederaufnehmen.
- **Risiko:** Ein korruptes/fremdes IndexedDB-Row wird defensiv verworfen
  (`isOutboxEntry`), statt die Timeline zu blockieren.

## Alternativen

- **Klartext-Puffer:** einfacher anzuzeigen, verletzt aber das lokale
  Bedrohungsmodell. Verworfen.
- **Server-seitige Zustellwarteschlange:** würde Klartext-Metadaten und
  Server-Logik für Client-Zustand erfordern; der Server soll dumm bleiben.
  Verworfen.
- **Nur In-Memory-Outbox:** verliert Nachrichten bei Reload. Verworfen.
