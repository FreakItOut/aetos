# ADR 0003 — WS-Event-Routing pro Konversation

- **Status:** Accepted
- **Datum:** 2026-12-06
- **Betrifft:** `apps/api/src/ws/gateway.ts`, `apps/api/src/ws/pubsub.ts`,
  `apps/web/src/chat`, `packages/protocol` (WS-Schema)

## Kontext

Mehrere API-Instanzen bedienen dieselben Nutzer; ein Gerät kann an jeder
Instanz hängen. Ephemere Ereignisse (Typing, Lesestand) sollen nur die
Verbindungen erreichen, die die betroffene Konversation wirklich offen haben —
sonst entstehen unnötige Last und Informationslecks. Nachrichten selbst sind
gerätespezifisch (ein Envelope pro Zielgerät) und dürfen nicht an alle
Verbindungen eines Nutzers gehen.

## Entscheidung

1. **Gerätegenaue Zustellung für Nachrichten:** `message-delivery` nennt pro
   Payload eine `deviceId`; jede Gateway-Instanz sendet nur an Verbindungen
   dieses Geräts (`registry.connectionsForDevice`).
2. **Abonnements pro Verbindung:** Der Client meldet mit
   `conversations.subscribe` die volle Liste seiner offenen Konversationen. Der
   Server prüft **pro ID** die Mitgliedschaft (`requireMembership`) und
   übernimmt nur erlaubte IDs; nicht erlaubte werden still verworfen (kein
   Push-Leak, nur Debug-Log).
3. **Filter vor dem Publish:** `typing` wird nur publiziert, wenn die
   Konversation abonniert ist. `presence.updated` erreicht nur Verbindungen,
   die den betroffenen Nutzer abonniert haben.
4. **Fan-out über Redis Pub/Sub** (`RedisChannels.gateway`): Jede Instanz liest
   dasselbe Event und filtert lokal gegen ihre Registry. Redis ist Transport,
   nicht Wahrheit — die Autorisierung passiert vor dem Publish im Gateway.
5. **Ersetzend, nicht additiv:** Ein neues `conversations.subscribe` ersetzt
   die bisherigen Abonnements der Verbindung (kein unbegrenztes Wachstum).
   Ergebnis wird mit `conversations.subscribed` bestätigt.

## Folgen

- **Positiv:** Minimaler Fan-out, keine Typing-/Receipt-Last für geschlossene
  Chats, keine versehentliche Zustellung an fremde Geräte.
- **Positiv:** Horizontale Skalierung ohne Sticky Sessions; jede Instanz kann
  jedes Event verarbeiten.
- **Negativ:** Der Client muss Abonnements aktuell halten; ein fehlendes
  Abo bedeutet stilles Ausbleiben von Typing/Receipts (Nachrichten kommen
  trotzdem gerätegenau an).
- **Negativ:** Redis Pub/Sub ist at-most-once. Ein Reconnect heilt das über
  `sync.request` mit Cursor, nicht über Replay des Pub/Sub.
- **Risiko:** `conversations.subscribe` mit sehr vielen IDs kostet
  Membership-Checks; das per-Connection-Rate-Limit begrenzt die Frequenz.

## Alternativen

- **Broadcast an alle Verbindungen eines Nutzers:** einfach, aber leakt
  Typing/Metadaten in nicht geöffnete Chats und skaliert schlecht. Verworfen.
- **Server-seitige Subscription-Registry in Redis (pro Konversation):**
  zusätzlicher Zustand und Invalidierung bei Reconnect; der lokale Filter ist
  billiger und robuster. Verworfen.
- **Redis Streams statt Pub/Sub:** at-least-once und Replay, aber der
  Sync-Pfad (`sync.request`) deckt Offline bereits ab. Verworfen.
