/**
 * Bekannte, bewusst akzeptierte a11y-Befunde (Baseline) für `e2e/a11y.spec.ts`.
 *
 * Warum nicht einfach „Regel erlauben"?
 * ------------------------------------
 * Eine Allowlist nur nach `ruleId` würde **jeden neuen** Verstoß derselben Regel
 * verschluckt — z. B. eine neue Schaltfläche ohne Namen, nur weil
 * `button-name` schon einmal akzeptiert wurde. Deshalb ist jeder Eintrag an
 * einen **stabilen HTML-Fragment** des betroffenen Elements gebunden:
 * Erlaubt ist genau dieses Element, nicht die Regel.
 *
 * Ziel ist „keine neuen Befunde", nicht „sofort null". Ein Befund wird nur
 * aufgenommen, wenn er reproduzierbar ist, eine Begründung (≥ 20 Zeichen) hat
 * und entweder ein Produktfix außerhalb des Auftrags (Produktlogik) oder ein
 * bewusster Kompromiss ist.
 *
 * Abbau: Befund im Code beheben und den Eintrag löschen. Bleibt der Lauf
 * grün, war es der letzte seiner Art. Ein Eintrag, der nicht mehr auftritt, ist
 * unkritisch — die Baseline ist eine Obergrenze, keine Pflichtliste.
 *
 * Stand: 2026-12-06. Die Liste ist derzeit **leer**: Präsenz-Punkt und
 * Admin-Badge haben `role="img"`, der Senden-Button ein dauerhaftes
 * `aria-label`, und der Backup-Hinweis-Link nutzt seinen sichtbaren Text als
 * Accessible Name. Der Selbsttest in `a11y.spec.ts` bleibt aktiv, damit neue
 * Einträge weiterhin begründet und elementgenau sein müssen.
 */
export interface KnownA11yNode {
  /** axe-Regel-ID (z. B. `aria-prohibited-attr`). */
  ruleId: string;
  /**
   * Teilstring des gerenderten `node.html`, der das Element eindeutig
   * identifiziert (data-testid, stabile Klasse, Titel). Muss im HTML des
   * Befunds vorkommen.
   */
  htmlFragment: string;
  /** Betroffener Bereich (nur für die Lesbarkeit der Baseline). */
  scope: string;
  /** Warum der Befund aktuell akzeptiert wird (≥ 20 Zeichen). */
  reason: string;
}

export const KNOWN_A11Y_NODES: readonly KnownA11yNode[] = [
];

/** Prüft, ob ein gefundener Knoten durch die Baseline gedeckt ist. */
export function isKnownNode(ruleId: string, html: string): boolean {
  return KNOWN_A11Y_NODES.some(
    (entry) =>
      entry.ruleId === ruleId && entry.htmlFragment !== '' && html.includes(entry.htmlFragment),
  );
}

/** Regel-IDs, die überhaupt in der Baseline vorkommen (nur für Diagnose). */
export const KNOWN_RULE_IDS: ReadonlySet<string> = new Set(
  KNOWN_A11Y_NODES.map((entry) => entry.ruleId),
);
