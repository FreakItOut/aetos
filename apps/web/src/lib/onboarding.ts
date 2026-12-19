/**
 * Erststart-Onboarding (lokal, versioniert, konto-/serverbunden).
 *
 * Zustände je Konto (Schlüssel: Server-Scope + Konto-ID):
 *  - `backup: 'pending'`  → Backup-Hinweis nach der ersten Anmeldung/Registrierung
 *  - `backup: 'done' | 'skipped'` (und `completedAt: null`) → einmalige „Alles bereit“-Checkliste
 *  - `completedAt !== null` → Onboarding abgeschlossen, nie wieder zeigen
 *
 * Der Kontoschlüssel kommt aus dem `AuthProvider` (Profil nach `me()`), damit
 * ein zweiter Nutzer auf demselben Browser weder den abgeschlossenen Zustand
 * noch den Backup-Hinweis des vorherigen Kontos erbt. Bestandsnutzer haben
 * entweder gar keinen Eintrag (Session bereits vorhanden) oder werden im Chat
 * automatisch still abgeschlossen, sobald vorhandene Konversationen geladen
 * sind. Es werden keine Server-Daten übertragen.
 */
import { accountScopeId } from './accountScope';
import { dismissBackupReminder } from './backupReminder';
import { readLastKeyBackupForAccount } from './securityDashboard';

export const ONBOARDING_STORAGE_KEY = 'nexus.onboarding.v2';
export const ONBOARDING_VERSION = 2;
/** Wird nach jeder erfolgreichen Änderung des Onboarding-Zustands gefeuert. */
export const ONBOARDING_CHANGED_EVENT = 'nexus:onboarding-changed';

export type OnboardingBackupState = 'pending' | 'done' | 'skipped';

export interface OnboardingState {
  version: typeof ONBOARDING_VERSION;
  startedAt: string;
  backup: OnboardingBackupState;
  completedAt: string | null;
}

interface OnboardingStore {
  version: typeof ONBOARDING_VERSION;
  accounts: Record<string, OnboardingState>;
}

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isBackupState(value: unknown): value is OnboardingBackupState {
  return value === 'pending' || value === 'done' || value === 'skipped';
}

function parseState(value: unknown): OnboardingState | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record['version'] !== ONBOARDING_VERSION) return null;
  if (!isIsoDate(record['startedAt'])) return null;
  if (!isBackupState(record['backup'])) return null;
  const completedAt = record['completedAt'];
  if (completedAt !== null && !isIsoDate(completedAt)) return null;
  return {
    version: ONBOARDING_VERSION,
    startedAt: record['startedAt'],
    backup: record['backup'],
    completedAt,
  };
}

function readStore(): OnboardingStore {
  const empty: OnboardingStore = { version: ONBOARDING_VERSION, accounts: {} };
  try {
    const raw = storage()?.getItem(ONBOARDING_STORAGE_KEY);
    if (raw === null || raw === undefined) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return empty;
    const record = parsed as Record<string, unknown>;
    if (record['version'] !== ONBOARDING_VERSION) return empty;
    const accountsRaw = record['accounts'];
    if (typeof accountsRaw !== 'object' || accountsRaw === null || Array.isArray(accountsRaw)) {
      return empty;
    }
    const accounts: Record<string, OnboardingState> = {};
    for (const [scope, value] of Object.entries(accountsRaw as Record<string, unknown>)) {
      const state = parseState(value);
      if (state !== null) accounts[scope] = state;
    }
    return { version: ONBOARDING_VERSION, accounts };
  } catch {
    return empty;
  }
}

function emitChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(ONBOARDING_CHANGED_EVENT));
  } catch {
    // Kein Event-System (z. B. Test-Harness) → Aufrufer liest neu.
  }
}

function writeStore(store: OnboardingStore): boolean {
  try {
    const target = storage();
    if (target === null) return false;
    target.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    // Privater Modus/blockierter Speicher: Onboarding gilt nur für die Sitzung.
    return false;
  }
}

function writeAccountState(state: OnboardingState): void {
  const scope = accountScopeId();
  if (scope === null) return;
  const store = readStore();
  store.accounts[scope] = state;
  // Nur bei erfolgreicher Persistenz eventen, damit Listener bei
  // Quota-/Storage-Fehlern keine Schleife auslösen.
  if (writeStore(store)) emitChanged();
}

/** Gespeicherten Zustand des aktuellen Kontos lesen; ungültige Versionen werden ignoriert. */
export function readOnboardingState(): OnboardingState | null {
  const scope = accountScopeId();
  if (scope === null) return null;
  return readStore().accounts[scope] ?? null;
}

/** Läuft das Onboarding gerade (nicht abgeschlossen)? */
export function isOnboardingActive(state: OnboardingState | null = readOnboardingState()): boolean {
  return state !== null && state.completedAt === null;
}

/** Startet ein frisches Onboarding (z. B. nach erfolgreicher Registrierung). */
export function startOnboarding(now: Date = new Date()): OnboardingState {
  const state: OnboardingState = {
    version: ONBOARDING_VERSION,
    startedAt: now.toISOString(),
    backup: 'pending',
    completedAt: null,
  };
  writeAccountState(state);
  // Die ältere, origin-globale Backup-Leiste wird vom neuen Onboarding abgelöst.
  dismissBackupReminder();
  return state;
}

/**
 * Nach erfolgreicher Anmeldung: bestehendes Onboarding des Kontos fortsetzen,
 * aber Bestandsnutzer mit vorhandenem (kontogebundenem) Backup nicht erneut
 * behelligen.
 */
export function beginOnboardingAfterLogin(now: Date = new Date()): OnboardingState {
  const existing = readOnboardingState();
  if (existing !== null) return existing;

  if (readLastKeyBackupForAccount() !== null) {
    const completed: OnboardingState = {
      version: ONBOARDING_VERSION,
      startedAt: now.toISOString(),
      backup: 'done',
      completedAt: now.toISOString(),
    };
    writeAccountState(completed);
    dismissBackupReminder();
    return completed;
  }

  return startOnboarding(now);
}

/** Backup-Hinweis als erledigt/übersprungen markieren → „Alles bereit“-Checkliste. */
export function markOnboardingBackupResolved(
  outcome: Exclude<OnboardingBackupState, 'pending'>,
): OnboardingState | null {
  const existing = readOnboardingState();
  if (existing === null || existing.backup === outcome) return existing;
  // Auch ein still abgeschlossenes Onboarding (Bestandsnutzer/frisch mit
  // vorhandenen Chats) kann den offenen Backup-Hinweis noch auflösen.
  if (existing.backup !== 'pending') return existing;
  const next: OnboardingState = { ...existing, backup: outcome };
  writeAccountState(next);
  return next;
}

/** Onboarding endgültig abschließen (auch still für Bestandsnutzer). */
export function completeOnboarding(now: Date = new Date()): OnboardingState | null {
  const existing = readOnboardingState();
  if (existing === null || existing.completedAt !== null) return existing;
  const next: OnboardingState = { ...existing, completedAt: now.toISOString() };
  writeAccountState(next);
  return next;
}

/** Nur für Tests: Onboarding-Markierungen entfernen. */
export function resetOnboardingForTests(): void {
  try {
    storage()?.removeItem(ONBOARDING_STORAGE_KEY);
  } catch {
    // egal
  }
}
