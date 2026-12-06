/**
 * Zugänglichkeits-Smoke-Tests (axe-core) für Login, Chat, Einstellungen und
 * das Call-Panel — Desktop und Mobil.
 *
 * Geprüft werden **nur** `serious`/`critical`-Violations. `moderate`/`minor`
 * bleiben außen vor, sonst wäre der Bestand an Stilhinweisen dauernd rot und
 * das Gate würde abgeschaltet.
 *
 * Die Baseline (`e2e/a11y-baseline.ts`) erlaubt **einzelne, dokumentierte
 * Elemente**, nicht ganze Regeln: Ein neuer Verstoß derselben Regel schlägt
 * weiterhin fehl. Damit ist „keine neuen Befunde" hart geprüft.
 *
 * Call-Panel: Der Test öffnet einen echten Sprachcall (zwei Nutzer, Fake-Geräte
 * aus `playwright.config.ts`) und prüft die echte, lazy geladene
 * LiveKit-Oberfläche — nicht ein synthetisches Overlay.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { KNOWN_A11Y_NODES, isKnownNode } from './a11y-baseline';
import {
  closeUsers,
  createDm,
  goToChat,
  newProjectContext,
  openConversation,
  openDm,
  openSettings,
  openSettingsSection,
  registerUser,
  startCallAndAccept,
} from './helpers';

const SEVERITIES = ['serious', 'critical'] as const;

interface Finding {
  ruleId: string;
  impact: string | null;
  help: string;
  nodes: Array<{ target: string; html: string; summary: string }>;
}

/** Die Sidebar ist auf Mobil ein Drawer außerhalb des Viewports. */
const MOBILE_SIDEBAR_EXCLUDE = ['aside[aria-label="Seitenleiste"]'];

function isMobile(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1280) < 1024;
}

/**
 * Führt axe auf der aktuellen Seite aus. `exclude` nimmt Selektoren auf, die
 * für einen Bereich bewusst nicht geprüft werden (z. B. der Mobil-Drawer).
 */
async function seriousViolations(page: Page, exclude: string[] = []): Promise<Finding[]> {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  for (const selector of exclude) builder = builder.exclude(selector);

  const results = await builder.analyze();
  return results.violations
    .filter((violation) => SEVERITIES.includes(violation.impact as (typeof SEVERITIES)[number]))
    .map((violation) => ({
      ruleId: violation.id,
      impact: violation.impact ?? null,
      help: violation.help,
      nodes: violation.nodes.map((node) => ({
        target: Array.isArray(node.target) ? node.target.join(' ') : String(node.target),
        html: node.html,
        summary: (node.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 200),
      })),
    }));
}

/**
 * Entfernt die dokumentierte Baseline (exakt je Element) und formatiert den
 * Rest so, dass die Behebung direkt möglich ist.
 */
function unexpected(findings: Finding[], context: string): string {
  const lines: string[] = [];
  let count = 0;

  for (const finding of findings) {
    const fresh = finding.nodes.filter((node) => !isKnownNode(finding.ruleId, node.html));
    if (fresh.length === 0) continue;
    count += fresh.length;
    lines.push(`  - [${finding.impact}] ${finding.ruleId}: ${finding.help}`);
    for (const node of fresh.slice(0, 3)) {
      lines.push(`      ${node.target}`);
      lines.push(`      ${node.html.replace(/\s+/g, ' ').slice(0, 240)}`);
      if (node.summary !== '') lines.push(`      ${node.summary}`);
    }
    if (fresh.length > 3) lines.push(`      (+${fresh.length - 3} weitere Knoten)`);
  }

  if (count === 0) return '';
  return (
    `${context}: ${count} neue a11y-Violation(s) (serious/critical).\n` +
    `Entweder beheben oder in e2e/a11y-baseline.ts mit Begründung aufnehmen:\n${lines.join('\n')}`
  );
}

/** Prüft einen Bereich und schlägt bei neuen Befunden mit Detailbericht fehl. */
async function expectNoNewViolations(
  page: Page,
  context: string,
  exclude: string[] = [],
): Promise<void> {
  const findings = await seriousViolations(page, exclude);
  const message = unexpected(findings, context);
  expect(message, message).toBe('');
}

/** Wie `expectNoNewViolations`, aber ohne Fehlschlag — für den Befundbericht. */
async function collectViolations(page: Page, exclude: string[] = []): Promise<Finding[]> {
  return seriousViolations(page, exclude);
}

/**
 * Baseline-Selbsttest: jeder Eintrag braucht einen echten Selektor und eine
 * Begründung. Verhindert, dass die Allowlist still zur leeren Ausnahme wird.
 */
test('a11y-Baseline ist begründet und selektiv (keine Regel-Pauschale)', () => {
  for (const entry of KNOWN_A11Y_NODES) {
    expect(entry.ruleId.length, 'ruleId fehlt').toBeGreaterThan(0);
    expect(entry.htmlFragment.length, `Selektor fehlt: ${entry.ruleId}`).toBeGreaterThan(3);
    expect(entry.reason.length, `Begründung zu kurz: ${entry.ruleId}`).toBeGreaterThanOrEqual(20);
  }
  // Regel-IDs dürfen mehrfach vorkommen (mehrere Elemente), aber nie ohne
  // HTML-Fragment — die Baseline ist elementgenau, nicht regelweit.
  for (const entry of KNOWN_A11Y_NODES) {
    expect(entry.htmlFragment, `Regelweite Ausnahme ist nicht erlaubt: ${entry.ruleId}`).not.toBe(
      '*',
    );
  }
});

test.describe('Zugänglichkeit (axe, serious/critical)', () => {
  test('Login und Registrierung: keine neuen serious/critical-Violations', async ({ browser }) => {
    const context = await newProjectContext(browser);
    const page = await context.newPage();
    try {
      await page.goto('/login');
      await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible({
        timeout: 45_000,
      });
      await expectNoNewViolations(page, 'Login');

      await page.goto('/register');
      await expect(page.getByRole('heading', { name: 'Konto erstellen' })).toBeVisible({
        timeout: 45_000,
      });
      await expectNoNewViolations(page, 'Registrierung');
    } finally {
      await context.close().catch(() => undefined);
    }
  });

  test('Chat, Einstellungen und Call-Panel: keine neuen serious/critical-Violations', async ({
    browser,
  }) => {
    test.setTimeout(420_000);

    const alice = await registerUser(browser, 'alice');
    const bob = await registerUser(browser, 'bob');
    const exclude = isMobile(alice.page) ? MOBILE_SIDEBAR_EXCLUDE : [];
    const findings: Array<{ scope: string; rules: string[] }> = [];

    try {
      await createDm(alice, bob);
      await openConversation(alice.page, bob.displayName);

      // ── Chat-Shell (Sidebar, Liste, Composer, Header) ────────────────────
      await expectNoNewViolations(alice.page, 'Chat', exclude);
      findings.push({
        scope: 'Chat',
        rules: (await collectViolations(alice.page, exclude)).map((item) => item.ruleId),
      });

      // ── Einstellungen: Konto ──────────────────────────────────────────────
      await openSettings(alice.page);
      await expectNoNewViolations(alice.page, 'Einstellungen/Konto', exclude);

      // ── Einstellungen: Sicherheit (Sitzungen, Geräte, TOTP, Passkeys) ────
      await openSettingsSection(alice.page, 'security');
      await expectNoNewViolations(alice.page, 'Einstellungen/Sicherheit', exclude);

      // ── Einstellungen: Darstellung ────────────────────────────────────────
      await openSettingsSection(alice.page, 'appearance');
      await expectNoNewViolations(alice.page, 'Einstellungen/Darstellung', exclude);

      // ── Call-Panel (echter Call, lazy LiveKit-Oberfläche) ────────────────
      // `goToChat` behandelt Desktop und Mobil; danach die DM erneut öffnen,
      // damit der Call aus einem offenen Composer startet.
      await goToChat(alice.page);
      await openConversation(alice.page, bob.displayName);
      await openDm(bob.page, alice.displayName);

      await startCallAndAccept(alice, bob);
      await expect(alice.page.getByTestId('call-overlay')).toBeVisible({ timeout: 90_000 });
      // Kurz warten, bis die LiveKit-Oberfläche (Key, Teilnehmer) gerendert ist.
      await alice.page.waitForTimeout(3_000);
      await expectNoNewViolations(alice.page, 'Call-Panel', exclude);
      findings.push({
        scope: 'Call-Panel',
        rules: (await collectViolations(alice.page, exclude)).map((item) => item.ruleId),
      });

      // Aufräumen ist best-effort: Der Befund ist bereits geprüft, ein
      // abweichender Call-Zustand soll den a11y-Bericht nicht verdecken.
      await alice.page
        .getByTestId('call-leave')
        .click({ timeout: 5_000 })
        .catch(() => undefined);
      await expect(alice.page.getByTestId('call-overlay'))
        .toHaveCount(0, { timeout: 30_000 })
        .catch(() => undefined);
    } finally {
      // Befundbericht: welche bekannten Regeln sind in welchem Bereich aktiv?
      // (Nur Ausgabe — die Baseline prüft bereits elementgenau.)
      for (const item of findings) {
        const known = item.rules.filter((rule) => KNOWN_A11Y_NODES.some((e) => e.ruleId === rule));
        if (known.length > 0) {
          console.log(`[a11y] ${item.scope}: Baseline aktiv für ${[...new Set(known)].join(', ')}`);
        }
      }
      await closeUsers(alice, bob);
    }
  });
});
