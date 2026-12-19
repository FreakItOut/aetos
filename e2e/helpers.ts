import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** E2EE-Passphrase (min. 12 Zeichen, wie im Frontend gefordert). */
export const E2EE_PASSPHRASE_PREFIX = 'E2E-passphrase-';

export interface TestUser {
  context: BrowserContext;
  page: Page;
  handle: string;
  displayName: string;
  passphrase: string;
  /** Login-Passwort des Accounts (für Geräte-Umzug/Neu-Login). */
  password: string;
}

function randomSuffix(): string {
  return randomBytes(4).toString('hex');
}

/**
 * Viewport/Touch/UA des laufenden Playwright-Projekts. `browser.newContext()`
 * erbt die `use`-Optionen des Projekts nicht automatisch — ohne diese Werte
 * würden die Mobile-Tests in einem Desktop-Kontext laufen.
 */
function projectContextOptions(): NonNullable<Parameters<Browser['newContext']>[0]> {
  const use = test.info().project.use;
  return {
    ...(use.viewport !== undefined ? { viewport: use.viewport } : {}),
    ...(use.isMobile !== undefined ? { isMobile: use.isMobile } : {}),
    ...(use.hasTouch !== undefined ? { hasTouch: use.hasTouch } : {}),
    ...(use.deviceScaleFactor !== undefined ? { deviceScaleFactor: use.deviceScaleFactor } : {}),
    ...(use.userAgent !== undefined ? { userAgent: use.userAgent } : {}),
  } as NonNullable<Parameters<Browser['newContext']>[0]>;
}

/** Mobile (< `lg`): Konversations-Sidebar ist ein Drawer außerhalb des Viewports. */
function isMobileLayout(page: Page): boolean {
  const viewport = page.viewportSize();
  return viewport !== null && viewport.width < 1024;
}

/**
 * Öffnet auf Mobile den Sidebar-Drawer, damit Konversationsliste, Filter und
 * Einstellungen-Link bedienbar sind. Auf Desktop ist das ein No-op.
 */
export async function ensureSidebar(page: Page): Promise<void> {
  if (!isMobileLayout(page)) return;
  const sidebar = page.locator('aside[aria-label="Seitenleiste"]');
  await expect(sidebar).toBeAttached();
  const box = await sidebar.boundingBox();
  if (box !== null && box.x >= 0) return;

  const opener = page.getByRole('button', { name: 'Seitenleiste öffnen' }).first();
  await expect(opener).toBeVisible({ timeout: 15_000 });
  await opener.click();
  await expect
    .poll(async () => (await sidebar.boundingBox())?.x ?? -1, { timeout: 10_000 })
    .toBeGreaterThanOrEqual(0);
}

/**
 * Schließt auf Mobile den Sidebar-Drawer nach dem Anlegen einer Konversation
 * (der Dialog schließt den Drawer nicht selbst). Auf Desktop ein No-op.
 */
export async function closeSidebar(page: Page): Promise<void> {
  if (!isMobileLayout(page)) return;
  const sidebar = page.locator('aside[aria-label="Seitenleiste"]');
  const box = await sidebar.boundingBox();
  if (box === null) return;
  const offscreenX = -box.width + 1;
  if (box.x <= offscreenX) return;

  // Die Auswahl einer Konversation startet bereits die Schließ-Animation;
  // Escape ist dort ein No-op. Bei offenem Drawer (nach Konversation anlegen)
  // schließt der globale Escape-Handler ihn zuverlässig.
  if (box.x >= 0) await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await sidebar.boundingBox())?.x ?? offscreenX, { timeout: 10_000 })
    .toBeLessThanOrEqual(offscreenX);
}

/**
 * Browser-Context mit den Viewport-/Touch-/UA-Optionen des laufenden Projekts.
 * `browser.newContext()` erbt die `use`-Optionen des Projekts nicht automatisch.
 */
export async function newProjectContext(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: process.env['E2E_BASE_URL'] ?? 'http://localhost:5174',
    permissions: ['microphone', 'camera'],
    ...projectContextOptions(),
  });
}

/**
 * Registriert einen frischen Nutzer über die UI und schließt die
 * E2EE-Ersteinrichtung ab (Schlüssel-Upload inklusive). Erst danach ist das
 * Chat-Layout sichtbar.
 */
export async function registerUser(browser: Browser, label: string): Promise<TestUser> {
  const suffix = randomSuffix();
  const handle = `e2etest${label}${suffix}`.toLowerCase();
  const displayName = `E2E ${label.toUpperCase()} ${suffix}`;
  const passphrase = `${E2EE_PASSPHRASE_PREFIX}${suffix}`;
  const password = `pw-${suffix}`;

  const context = await newProjectContext(browser);
  const page = await context.newPage();

  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Konto erstellen' })).toBeVisible();
  await page.getByLabel('Handle', { exact: true }).fill(handle);
  await page.getByLabel('Anzeigename', { exact: true }).fill(displayName);
  await page.getByLabel(/^Passwort/).fill(password);
  await page.getByRole('button', { name: 'Registrieren', exact: true }).click();

  // E2EE-Ersteinrichtung. Argon2id + Key-Upload dürfen einige Sekunden dauern.
  await expect(
    page.getByRole('heading', { name: 'Ende-zu-Ende-Verschlüsselung einrichten' }),
  ).toBeVisible({ timeout: 45_000 });
  await page.getByLabel('Passphrase', { exact: true }).fill(passphrase);
  await page.getByLabel('Passphrase bestätigen', { exact: true }).fill(passphrase);
  await page.getByRole('button', { name: 'Einrichten', exact: true }).click();

  // Chat-Shell ist erst nach erfolgreichem Bootstrap/Key-Upload sichtbar.
  await expect(page.getByTestId('conversation-create')).toBeAttached({ timeout: 120_000 });
  // Mobile: Drawer öffnen, damit Handle + Konversationsliste sichtbar/bedienbar sind.
  await ensureSidebar(page);
  await expect(page.getByTestId('conversation-create')).toBeVisible();
  await expect(page.getByText(`@${handle}`)).toBeVisible();

  return { context, page, handle, displayName, passphrase, password };
}

/**
 * Meldet einen bestehenden Account in einem frischen Browser-Context an
 * (frischer Storage = neues Gerät) und richtet dort eine neue E2EE-Identität
 * mit eigener Geräte-Passphrase ein.
 */
export async function loginUser(
  browser: Browser,
  account: { handle: string; displayName: string; password: string },
  devicePassphrase: string,
): Promise<TestUser> {
  const context = await newProjectContext(browser);
  const page = await context.newPage();

  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Willkommen zurück' })).toBeVisible();
  await page.getByLabel('Handle', { exact: true }).fill(account.handle);
  await page.getByLabel('Passwort', { exact: true }).fill(account.password);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();

  // Frischer Context → E2EE-Setup mit neuer Geräteidentität.
  await expect(
    page.getByRole('heading', { name: 'Ende-zu-Ende-Verschlüsselung einrichten' }),
  ).toBeVisible({ timeout: 45_000 });
  await page.getByLabel('Passphrase', { exact: true }).fill(devicePassphrase);
  await page.getByLabel('Passphrase bestätigen', { exact: true }).fill(devicePassphrase);
  await page.getByRole('button', { name: 'Einrichten', exact: true }).click();
  await expect(page.getByTestId('conversation-create')).toBeAttached({ timeout: 120_000 });
  await ensureSidebar(page);
  await expect(page.getByTestId('conversation-create')).toBeVisible();

  return {
    context,
    page,
    handle: account.handle,
    displayName: account.displayName,
    passphrase: devicePassphrase,
    password: account.password,
  };
}

/** Entsperrt eine nach Reload gesperrte E2EE-Sitzung. */
export async function unlockE2EE(page: Page, passphrase: string): Promise<void> {
  await expect(page.getByTestId('e2ee-passphrase')).toBeVisible({ timeout: 45_000 });
  await page.getByTestId('e2ee-passphrase').fill(passphrase);
  await page.getByTestId('e2ee-submit').click();
  // Mobile: Chat-Shell liegt hinter dem geschlossenen Drawer; Attached genügt.
  await expect(page.getByTestId('conversation-create')).toBeAttached({ timeout: 120_000 });
}

export type SettingsSection =
  | 'account'
  | 'appearance'
  | 'notifications'
  | 'chat'
  | 'calls'
  | 'privacy'
  | 'security'
  | 'data'
  | 'about';

/**
 * Navigiert innerhalb der Einstellungen zur gewünschten Sektion. Desktop nutzt
 * die Sidebar-Navigation, Mobile das Section-Select.
 */
export async function openSettingsSection(page: Page, section: SettingsSection): Promise<void> {
  const select = page.getByTestId('settings-section-select');
  if (await select.isVisible().catch(() => false)) {
    await select.selectOption(section);
  } else {
    const nav = page.getByTestId(`settings-nav-${section}`);
    await expect(nav).toBeVisible({ timeout: 30_000 });
    await nav.click();
  }
  await expect(page.getByTestId(`settings-section-${section}`)).toBeVisible({
    timeout: 30_000,
  });
}

/** Öffnet Einstellungen (Konto-Sektion ist der Default). */
export async function openSettings(page: Page): Promise<void> {
  await ensureSidebar(page);
  await page.getByRole('link', { name: 'Einstellungen' }).first().click();
  await expect(page.getByRole('heading', { name: 'Einstellungen' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByTestId('settings-section-account')).toBeVisible();
}

/** Zurück zur Chat-Shell (von den Einstellungen). */
export async function goToChat(page: Page): Promise<void> {
  if (
    await page
      .getByRole('heading', { name: 'Einstellungen' })
      .isVisible()
      .catch(() => false)
  ) {
    await page.getByRole('link', { name: 'Zurück' }).click();
  }
  // Leerer Chat (keine Konversation ausgewählt) oder direkt der Composer.
  await expect(
    page
      .getByTestId('message-input')
      .or(page.getByRole('heading', { name: 'Wähle eine Konversation' })),
  ).toBeVisible({ timeout: 45_000 });
}

/** SFrame-Badge + verschlüsselter Medien-Hinweis, mit präziser Fehlermeldung. */
export async function expectSFrame(page: Page): Promise<void> {
  const overlay = page.getByTestId('call-overlay');
  const badge = page.getByTestId('call-sframe');
  try {
    await expect(badge).toBeVisible({ timeout: 45_000 });
  } catch (cause) {
    const text = (await overlay.count()) > 0 ? await overlay.innerText().catch(() => '') : '';
    const normalized = text.replace(/\s+/g, ' ').trim().slice(0, 400);
    const detail = text.includes('SFrame-E2EE konnte nicht aktiviert werden')
      ? 'UI meldet: „SFrame-E2EE konnte nicht aktiviert werden“ (session.e2eeEnabled=false).'
      : `Overlay-Text: ${normalized}`;
    throw new Error(`SFrame-Badge fehlt – Media-E2EE ist nicht aktiv. ${detail}`, { cause });
  }
  await expect(badge).toContainText('E2EE (SFrame)');
  await expect(overlay).toContainText('Medien sind Ende-zu-Ende-verschlüsselt (SFrame)');
  await expect(overlay).toContainText('der SFU sieht nur Chiffrat');
}

/** Liest den Call-Key-Fingerprint ohne zu warten; null solange „Key —“. */
async function tryReadCallKeyFingerprint(page: Page): Promise<string | null> {
  const element = page.getByTestId('call-key-fp');
  if ((await element.count()) === 0) return null;
  const text = (await element.innerText().catch(() => '')).trim();
  const match = /^Key ([0-9a-f]{8})$/i.exec(text);
  return match?.[1]?.toLowerCase() ?? null;
}

/**
 * Pollt, bis alle Beteiligten denselben Call-Key-Fingerprint sehen.
 * Die Key-Aushandlung kann nach der Sender-Key-Distribution noch einige
 * Sekunden brauchen (Settle/Retry); bei Timeout stehen alle Werte im Fehler.
 * `notEqualTo` erzwingt eine Rotation (neuer Key nach Owner-Leave).
 */
export async function expectSameCallKeyFingerprints(
  pages: Record<string, Page>,
  timeoutMs: number,
  options: { notEqualTo?: string } = {},
): Promise<string> {
  const format = (values: Record<string, string | null>): string =>
    Object.entries(values)
      .map(([name, value]) => `${name}=${value ?? '—'}`)
      .join(', ');

  const deadline = Date.now() + timeoutMs;
  let values: Record<string, string | null> = {};
  let reason = 'noch nicht gelesen';

  while (Date.now() < deadline) {
    const entries = await Promise.all(
      Object.entries(pages).map(
        async ([name, page]) => [name, await tryReadCallKeyFingerprint(page)] as const,
      ),
    );
    values = Object.fromEntries(entries);
    const list = entries.map(([, value]) => value);

    if (list.every((value): value is string => value !== null)) {
      if (new Set(list).size === 1) {
        if (options.notEqualTo === undefined || list[0] !== options.notEqualTo) {
          return list[0] as string;
        }
        reason = `Call-Key noch nicht rotiert (alter Key ${options.notEqualTo})`;
      } else {
        reason =
          options.notEqualTo === undefined
            ? 'Call-Key-Fingerprints unterschiedlich'
            : `Call-Key-Fingerprints unterschiedlich (alter Key ${options.notEqualTo})`;
      }
    } else {
      reason = 'Call-Key-Fingerprint noch nicht verfügbar';
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`${reason}: ${format(values)} (nach ${timeoutMs} ms)`);
}

/** Liest User-IDs zu Handles aus der E2E-Datenbank (für den Owner-Rang). */
export function fetchUserIds(handles: string[]): Record<string, string> {
  const container = process.env['E2E_POSTGRES_CONTAINER'] ?? 'nexus-postgres-1';
  const database = process.env['E2E_DATABASE'] ?? 'nexus_e2e';
  const list = handles.map((handle) => `'${handle.replace(/'/g, "''")}'`).join(', ');
  const sql = `select handle, id from users where handle in (${list})`;
  const output = execFileSync(
    'docker',
    ['exec', container, 'psql', '-U', 'nexus', '-d', database, '-tA', '-F', '|', '-c', sql],
    { encoding: 'utf8' },
  ).trim();

  const ids: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const [handle, id] = line.split('|');
    if (handle !== undefined && id !== undefined) ids[handle] = id;
  }
  return ids;
}

/** Sammelt SFrame-Entschlüsselungsfehler aus der Browser-Konsole. */
export function collectDecryptionErrors(page: Page, label: string, sink: string[]): void {
  page.on('console', (message) => {
    if (message.type() !== 'error' && message.type() !== 'warning') return;
    const text = message.text();
    if (/InvalidKey|Decryption failed/i.test(text)) sink.push(`${label}: ${text}`);
  });
}

/** Strenge Assertion: keine SFrame-Entschlüsselungsfehler im gesammelten Fenster. */
export function expectNoDecryptionErrors(sink: string[], context: string): void {
  expect(sink, `${context}: ${sink.join(' | ')}`).toEqual([]);
}

/** Legt als `sender` eine DM mit `recipient` an und wartet auf den Composer. */
export async function createDm(sender: TestUser, recipient: TestUser): Promise<void> {
  await ensureSidebar(sender.page);
  await sender.page.getByTestId('conversation-create').click();
  await sender.page.getByTestId('conversation-dm').click();
  await sender.page.getByTestId('conversation-handles').fill(recipient.handle);
  await sender.page.getByTestId('conversation-submit').click();
  // Dialog muss weg und der Composer zur NEUEN Konversation bereit sein —
  // sonst tippt der Aufrufer noch in die zuvor offene DM.
  await expect(sender.page.getByRole('dialog')).toHaveCount(0, { timeout: 45_000 });
  await expect(sender.page.getByTestId('message-input')).toBeVisible({ timeout: 45_000 });
  await expect(sender.page.getByTestId('message-input')).toBeEnabled({ timeout: 45_000 });
  await closeSidebar(sender.page);
}

/** Legt als `creator` eine Gruppe mit allen übergebenen Handles an. */
export async function createGroup(
  creator: TestUser,
  members: TestUser[],
  title: string,
): Promise<void> {
  await ensureSidebar(creator.page);
  await creator.page.getByTestId('conversation-create').click();
  await creator.page.getByRole('button', { name: 'Gruppe', exact: true }).click();
  await creator.page
    .getByTestId('conversation-handles')
    .fill(members.map((member) => member.handle).join(', '));
  await creator.page.getByLabel(/^Titel/).fill(title);
  await creator.page.getByTestId('conversation-submit').click();
  await expect(creator.page.getByRole('dialog')).toHaveCount(0, { timeout: 45_000 });
  await expect(creator.page.getByTestId('message-input')).toBeVisible({ timeout: 45_000 });
  await expect(creator.page.getByTestId('message-input')).toBeEnabled({ timeout: 45_000 });
  await closeSidebar(creator.page);
}

/** Öffnet eine Konversation in der Seitenleiste anhand ihres Anzeigenamens. */
export async function openConversation(page: Page, title: string): Promise<void> {
  await ensureSidebar(page);
  const item = page
    .locator('aside[aria-label="Seitenleiste"] li button')
    .filter({ hasText: title })
    .first();
  await expect(item).toBeVisible({ timeout: 45_000 });
  await item.click();
  await expect(page.getByTestId('message-input')).toBeVisible({ timeout: 20_000 });
  await closeSidebar(page);
}

/** Führt eine Nachrichtenaktion über Desktop-Hover bzw. das Touch-„…“-Sheet aus. */
async function runMessageAction(page: Page, body: string, actionTestId: string): Promise<void> {
  const row = page.locator('main li').filter({ hasText: body }).first();
  await expect(row).toBeVisible({ timeout: 45_000 });
  // Optimistische Nachrichten wechseln beim Server-Ack ihre ID
  // (`local:<clientId>` → Server-UUID) und werden dabei neu gemountet. Ein
  // offenes Touch-Menü würde mitten im Klick verschwinden; deshalb erst auf
  // die bestätigte Server-Nachricht warten.
  await expect
    .poll(
      async () => ((await row.getAttribute('data-message-id')) ?? '').startsWith('local:'),
      { timeout: 45_000 },
    )
    .toBe(false);
  const mobile = (page.viewportSize()?.width ?? 1280) < 1024;
  if (mobile) {
    await row.getByTestId('message-actions-trigger').click();
    await expect(page.getByTestId('message-actions-menu')).toBeVisible();
    await page.getByTestId(actionTestId).click();
  } else {
    await row.getByText(body, { exact: true }).hover();
    await row.getByTestId(actionTestId).click();
  }
}

/** Pinnt eine Nachricht über die UI und wartet auf den Pin-Indikator. */
export async function pinMessage(page: Page, body: string): Promise<void> {
  await runMessageAction(page, body, 'message-action-pin');
  const row = page.locator('main li').filter({ hasText: body }).first();
  await expect(row.getByTestId('message-pinned-indicator')).toBeVisible({ timeout: 30_000 });
}

/** Entfernt einen Pin über die UI. */
export async function unpinMessage(page: Page, body: string): Promise<void> {
  await runMessageAction(page, body, 'message-action-pin');
  const row = page.locator('main li').filter({ hasText: body }).first();
  await expect(row.getByTestId('message-pinned-indicator')).toHaveCount(0, { timeout: 30_000 });
}

/** Öffnet die bereits vorhandene DM in der Seitenleiste. */
export async function openDm(page: Page, otherDisplayName: string): Promise<void> {
  await openConversation(page, otherDisplayName);
}

/**
 * Startet einen Call über die Invite-Signalisierung und nimmt ihn auf der
 * Gegenseite an. Der Caller wechselt erst bei `call.updated` (active) in den
 * verbundenen Zustand — deshalb warten die Specs anschließend aufs Overlay.
 */
export async function startCallAndAccept(caller: TestUser, callee: TestUser): Promise<void> {
  await caller.page.getByTestId('call-start').click();
  await expect(callee.page.getByTestId('incoming-call')).toBeVisible({ timeout: 45_000 });
  await callee.page.getByTestId('incoming-accept').click();
}

/**
 * Tritt einem bereits klingelnden/aktiven Call bei (409-Pfad des Servers).
 * Wird für Gruppen-Mitglieder genutzt, deren Klingel-Karte mit dem ersten
 * `answer` geschlossen wurde.
 */
export async function joinActiveCall(user: TestUser): Promise<void> {
  await user.page.getByTestId('call-start').click();
}

export async function sendMessage(page: Page, body: string): Promise<void> {
  await page.getByTestId('message-input').fill(body);
  const sendButton = page.getByTestId('message-send');
  await sendButton.click();
  await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 30_000 });
  // Die optimistische Nachricht erscheint vor dem Server-Ack. Erst wenn der
  // Sende-Button nicht mehr `aria-busy` ist, ist der Sendevorgang abgeschlossen
  // (Nachricht serverbestätigt bzw. in der Outbox gelandet). So folgt keine
  // Aktion (Pin-Menü, Datei-Upload) mehr während eines Remounts/Encrypt-Races.
  await expect(sendButton).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 });
}

/**
 * DB-Gegenprobe: Klartext darf in `message_envelopes` nicht auftauchen
 * (weder im Ciphertext noch im Header), es muss aber mindestens ein Envelope
 * für die Nachricht existieren.
 */
export function assertNoPlaintextEnvelope(token: string): void {
  const container = process.env['E2E_POSTGRES_CONTAINER'] ?? 'nexus-postgres-1';
  const database = process.env['E2E_DATABASE'] ?? 'nexus_e2e';
  const sql =
    `select count(*) as total, ` +
    `count(*) filter (where position(convert_to('${token}', 'UTF8') in ciphertext) > 0 ` +
    `or coalesce(header, '') like '%${token}%') as leaks ` +
    `from message_envelopes`;
  const output = execFileSync(
    'docker',
    ['exec', container, 'psql', '-U', 'nexus', '-d', database, '-tA', '-F', '|', '-c', sql],
    { encoding: 'utf8' },
  ).trim();

  const [totalRaw, leaksRaw] = output.split('|');
  const total = Number(totalRaw);
  const leaks = Number(leaksRaw);
  expect(Number.isFinite(total)).toBe(true);
  expect(total).toBeGreaterThan(0);
  expect(leaks).toBe(0);
}

/** Schließt beide Browser-Kontexte (auch bei Fehlschlägen). */
export async function closeUsers(...users: TestUser[]): Promise<void> {
  await Promise.all(users.map((user) => user.context.close().catch(() => undefined)));
}
