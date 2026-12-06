# Architecture Decision Records (ADR)

Kurze, dauerhafte Notizen zu Entscheidungen, die die Architektur von Aetos
(Nexus) prägen. Ein ADR beschreibt **was** entschieden wurde, **warum**, welche
**Folgen** das hat und welche **Alternativen** verworfen wurden. Er ist kein
Tutorial — die Details stehen in [ARCHITECTURE.md](../ARCHITECTURE.md),
[PROTOCOL.md](../PROTOCOL.md) und [TESTING.md](../TESTING.md).

## Format

Jeder ADR ist 30–60 Zeilen lang und hat vier Abschnitte:

1. **Kontext** — Zwang, Problem, Randbedingungen.
2. **Entscheidung** — was gilt (präsens, verbindlich).
3. **Folgen** — positiv, negativ, Risiken, Betrieb.
4. **Alternativen** — was geprüft und verworfen wurde, mit Grund.

Status-Werte: `Accepted` (gilt), `Superseded by NNNN` (ersetzt), `Deprecated`.

## Index

| ADR                                      | Titel                                                       | Status   |
| ---------------------------------------- | ----------------------------------------------------------- | -------- |
| [0001](0001-e2ee-sender-keys.md)         | E2EE-Modell und Sender-Keys                                 | Accepted |
| [0002](0002-outbox-ciphertext-puffer.md) | Outbox als Ciphertext-Puffer                                | Accepted |
| [0003](0003-ws-event-routing.md)         | WS-Event-Routing pro Konversation                           | Accepted |
| [0004](0004-task-vs-service-betrieb.md)  | Task- vs. Dienst-Betrieb des lokalen Stacks                 | Accepted |
| [0005](0005-design-tokens-themes.md)     | Design-Tokens und Themes                                    | Accepted |
| [0006](0006-teststrategie.md)            | Teststrategie (Unit/Integration/E2E, Last-Härtung, Budgets) | Accepted |

## Neuen ADR anlegen

1. Nächste freie Nummer wählen (`0007-…`).
2. Dateiname: `NNNN-kebab-case-titel.md`.
3. Diesen Index ergänzen (gleiche Zeile, alphabetisch nach Nummer).
4. Wenn ein ADR ersetzt wird: alten Status auf `Superseded by NNNN` setzen,
   **nicht** löschen — die Historie bleibt nachvollziehbar.
