import { NexusE2EE } from '@nexus/sdk';
import {
  CryptoError,
  IndexedDbStore,
  MIN_PASSPHRASE_LENGTH,
  deriveMasterKeyFromPassphrase,
  generateMasterKeySalt,
} from '@nexus/crypto';
import { apiClient, SESSION_EXPIRED_EVENT } from './client';
import { resetInstallId } from './install';

/**
 * E2EE-Entsperrung.
 *
 *  - Salt: 16 Byte, base64, `localStorage['nexus.e2ee.salt']`; beim ersten
 *    Mal erzeugt. Enthält KEIN Schlüsselmaterial.
 *  - Passphrase → Argon2id → 32-Byte-Master-Key (nie gespeichert, nur im
 *    Speicher); `IndexedDbStore` bleibt verschlüsselt.
 *  - Modul-Singleton NUR im Speicher; `lock()` verwirft die Instanz.
 *
 * Falsche Passphrase äußert sich erst beim ersten Key-Store-Read als
 * `CryptoError('authentication_failed')`. Im Unlock-Modus → „Passphrase
 * falsch"; im Setup-Modus (kein Salt) → unvollständiger Einrichtungsversuch
 * (`OrphanedKeyStoreError`, Reset nötig).
 */

export const E2EE_SALT_STORAGE_KEY = 'nexus.e2ee.salt';
/** Erwarteter Identity-Fingerprint der aktuellen Installation (Desync-Erkennung). */
export const E2EE_IDENTITY_STORAGE_KEY = 'nexus.e2ee.identity';
export const E2EE_DB_NAME = 'nexus-e2ee';
export const E2EE_MIN_PASSPHRASE_LENGTH = MIN_PASSPHRASE_LENGTH; // 12
export const SALT_LENGTH = 16;
export const WRONG_PASSPHRASE_MESSAGE = 'Passphrase falsch';
export const ORPHANED_STORE_MESSAGE =
  'Auf diesem Gerät liegen lokale Schlüssel aus einem nicht abgeschlossenen Einrichtungsversuch. Sie können nur mit der damals gewählten Passphrase entsperrt werden.';
export const RESET_BLOCKED_MESSAGE =
  'IndexedDB ist blockiert — bitte andere Nexus-Tabs schließen und erneut versuchen.';
export const IDENTITY_CHANGED_MESSAGE =
  'Die E2EE-Identität dieses Geräts hat sich geändert (Speicher gelöscht?). Bitte erneut anmelden — dann wird ein neues Gerät angelegt.';

export type E2EEOpenMode = 'setup' | 'unlock';
export type E2EEFailure = 'wrong-passphrase' | 'orphaned-store' | 'unavailable';

export class WrongPassphraseError extends Error {
  constructor() {
    super(WRONG_PASSPHRASE_MESSAGE);
    this.name = 'WrongPassphraseError';
  }
}

export class OrphanedKeyStoreError extends Error {
  constructor() {
    super(ORPHANED_STORE_MESSAGE);
    this.name = 'OrphanedKeyStoreError';
  }
}

export class E2EEUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'E2EEUnavailableError';
  }
}

/** Neue E2EE-Identität unter derselben Installation (z. B. IndexedDB evictet). */
export class E2EEIdentityChangedError extends Error {
  constructor() {
    super(IDENTITY_CHANGED_MESSAGE);
    this.name = 'E2EEIdentityChangedError';
  }
}

let instance: NexusE2EE | null = null;
let instanceFingerprint: string | null = null;
/** Offener IndexedDB-Handle (für sauberes Schließen/Reset). */
let activeBackend: IndexedDbStore | null = null;

// ── Salt (base64, 16 B) ────────────────────────────────────────────────────

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i] ?? 0);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Vorhandenen Salt lesen; null, wenn noch keiner erzeugt wurde. */
export function readStoredSalt(): Uint8Array | null {
  const raw = storage()?.getItem(E2EE_SALT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const bytes = base64ToBytes(raw);
    if (bytes.length !== SALT_LENGTH) return null;
    return bytes;
  } catch {
    return null;
  }
}

/** Für die UI: wurde schon eingerichtet (Salt vorhanden)? */
export function hasStoredSalt(): boolean {
  return readStoredSalt() !== null;
}

function writeStoredSalt(salt: Uint8Array): void {
  storage()?.setItem(E2EE_SALT_STORAGE_KEY, bytesToBase64(salt));
}

// ── Status ─────────────────────────────────────────────────────────────────

export function getE2EE(): NexusE2EE | null {
  return instance;
}

export function getE2EEFingerprint(): string | null {
  return instanceFingerprint;
}

function isAuthFailure(cause: unknown): boolean {
  if (cause instanceof WrongPassphraseError) return true;
  if (cause instanceof CryptoError && cause.code === 'authentication_failed') return true;
  if (typeof cause === 'object' && cause !== null && (cause as { code?: unknown }).code === 'authentication_failed') {
    return true;
  }
  return false;
}

/** Kein Key-Store-Lesefehler, sondern ein widersprüchlicher lokaler Zustand. */
export function isOrphanedStoreError(cause: unknown): boolean {
  return cause instanceof OrphanedKeyStoreError;
}

/** Rückwärtskompatibler Name (Unlock-Modus). */
export function isWrongPassphraseError(cause: unknown): boolean {
  return isAuthFailure(cause);
}

/**
 * Klassifiziert einen Entsperr-/Einrichtungsfehler für die UI:
 *  - `authentication_failed` im **Setup** (kein Salt) = Orphan-Store,
 *  - `authentication_failed` im **Unlock** = falsche Passphrase,
 *  - alles andere = nicht verfügbar/Sonstiges.
 */
export function classifyE2EEError(cause: unknown, mode: E2EEOpenMode): E2EEFailure {
  if (isOrphanedStoreError(cause)) return 'orphaned-store';
  if (!isAuthFailure(cause)) return 'unavailable';
  return mode === 'setup' ? 'orphaned-store' : 'wrong-passphrase';
}

export function validatePassphrase(passphrase: string): string | null {
  if (passphrase.length < E2EE_MIN_PASSPHRASE_LENGTH) {
    return `Passphrase muss mindestens ${E2EE_MIN_PASSPHRASE_LENGTH} Zeichen haben.`;
  }
  return null;
}

// ─── Key-Backup (Verlauf auf neues Gerät) ─────────────────────────────────

/** Obergrenze der Backup-Datei (Textzeichen ≈ Bytes für ASCII-JSON). */
export const KEY_BACKUP_MAX_BYTES = 64 * 1024 * 1024;
export const KEY_BACKUP_TOO_LARGE_MESSAGE = 'Sicherung ist zu groß (maximal 64 MiB).';
export const KEY_BACKUP_UNAVAILABLE_MESSAGE = 'E2EE ist gesperrt — bitte zuerst entsperren.';

export interface KeyBackupRestoreResult {
  imported: number;
  skipped: number;
}

interface KeyBackupCapable {
  exportBackup(passphrase: string): Promise<string>;
  restoreBackup(backup: string, passphrase: string): Promise<KeyBackupRestoreResult>;
}

/** true, wenn der Backup-Text die Größen-Obergrenze überschreitet. */
export function isKeyBackupTooLarge(size: number): boolean {
  return size > KEY_BACKUP_MAX_BYTES;
}

/** Lokaler Dateiname mit Zeitstempel (keine Serverdaten). */
export function keyBackupFileName(now: Date = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `nexus-keybackup-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}.json`;
}

function requireKeyBackupInstance(): KeyBackupCapable {
  const e2ee = instance;
  if (e2ee === null) throw new E2EEUnavailableError(KEY_BACKUP_UNAVAILABLE_MESSAGE);
  const capable = e2ee as unknown as Partial<KeyBackupCapable>;
  if (typeof capable.exportBackup !== 'function' || typeof capable.restoreBackup !== 'function') {
    throw new E2EEUnavailableError(KEY_BACKUP_UNAVAILABLE_MESSAGE);
  }
  return e2ee as unknown as KeyBackupCapable;
}

/**
 * Erstellt eine verschlüsselte Key-Backup-Datei (JSON, `nexus-keybackup`).
 * Nur `plaintext/`, `session/` und `senderkey/`; keine Identität/Prekeys.
 * Es findet KEIN Upload statt — der Aufrufer lädt die Datei lokal herunter.
 */
export async function createKeyBackup(passphrase: string): Promise<{ fileName: string; text: string }> {
  const lengthError = validatePassphrase(passphrase);
  if (lengthError !== null) throw new E2EEUnavailableError(lengthError);
  const e2ee = requireKeyBackupInstance();
  const text = await e2ee.exportBackup(passphrase);
  if (isKeyBackupTooLarge(text.length)) throw new E2EEUnavailableError(KEY_BACKUP_TOO_LARGE_MESSAGE);
  return { fileName: keyBackupFileName(), text };
}

/** Liest eine Backup-Datei ein; füllt nur Lücken, überschreibt nichts. */
export async function restoreKeyBackup(text: string, passphrase: string): Promise<KeyBackupRestoreResult> {
  const lengthError = validatePassphrase(passphrase);
  if (lengthError !== null) throw new E2EEUnavailableError(lengthError);
  if (isKeyBackupTooLarge(text.length)) throw new E2EEUnavailableError(KEY_BACKUP_TOO_LARGE_MESSAGE);
  const e2ee = requireKeyBackupInstance();
  try {
    return await e2ee.restoreBackup(text, passphrase);
  } catch (cause) {
    if (isAuthFailure(cause)) throw new WrongPassphraseError();
    throw cause;
  }
}

// ── Unlock / Setup / Lock / Reset ──────────────────────────────────────────

function closeActiveBackend(): void {
  const backend = activeBackend;
  activeBackend = null;
  backend?.close();
}

/** Fingerprint vor `bootstrap()` (SDK-Getter; `null` bei leerem Store). */
function readIdentityFingerprint(e2ee: NexusE2EE): string | null {
  const value = (e2ee as unknown as { identityFingerprint?: string | null }).identityFingerprint;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function persistIdentityFingerprint(fingerprint: string): void {
  try {
    storage()?.setItem(E2EE_IDENTITY_STORAGE_KEY, fingerprint);
  } catch {
    // Fingerprint ist nur Diagnose; blockierter Speicher blockiert nicht.
  }
}

/**
 * Identitätswechsel auf derselben Installation: altes Gerät widerrufen,
 * Install-ID rotieren, abmelden und UI sofort auf Login schalten.
 * Läuft VOR `bootstrap()` — es werden keine neuen Prekeys unter der alten
 * Device-ID hochgeladen. Der Marker wird entfernt, damit der nächste Login
 * (neues Gerät) normal bootstrappen kann.
 */
async function abortIdentityTakeover(): Promise<never> {
  const deviceId = apiClient.currentDeviceId;
  if (deviceId !== null) {
    try {
      await apiClient.revokeDevice(deviceId);
    } catch {
      // Best effort: Revoke kickt Calls/rotiert Epoche; Fehler blockiert nicht.
    }
  }
  resetInstallId();
  try {
    await apiClient.logout();
  } catch {
    // Best effort: lokale Session wird dennoch verworfen.
  }
  try {
    storage()?.removeItem(E2EE_IDENTITY_STORAGE_KEY);
  } catch {
    // Blockierter Speicher → Marker bleibt; nächster Start erkennt erneut.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  }
  throw new E2EEIdentityChangedError();
}

/**
 * Öffnet den Store mit dem aus Passphrase+Salt abgeleiteten Master-Key.
 * `persistSalt` wird **direkt nach** erfolgreichem `NexusE2EE.create`
 * (Store damit entschlüsselbar) und **vor** `bootstrap()`/Key-Upload gerufen.
 */
async function openWithSalt(
  passphrase: string,
  salt: Uint8Array,
  mode: E2EEOpenMode,
  persistSalt?: (() => void) | undefined,
): Promise<NexusE2EE> {
  const lengthError = validatePassphrase(passphrase);
  if (lengthError !== null) throw new E2EEUnavailableError(lengthError);

  let masterKey: Uint8Array;
  try {
    masterKey = await deriveMasterKeyFromPassphrase(passphrase, salt);
  } catch (cause) {
    if (isAuthFailure(cause)) throw new WrongPassphraseError();
    throw cause;
  }

  // Alten Handle/Instanz verwerfen, damit nie zwei DB-Verbindungen offen sind.
  instance?.lock();
  instance = null;
  instanceFingerprint = null;
  closeActiveBackend();

  let backend: IndexedDbStore;
  try {
    backend = await IndexedDbStore.open({ dbName: E2EE_DB_NAME });
  } catch (cause) {
    throw new E2EEUnavailableError(
      `Schlüsselspeicher nicht verfügbar: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
  }
  activeBackend = backend;

  let e2ee: NexusE2EE;
  try {
    // `create` führt bereits den ersten Key-Store-Read aus
    // (`loadIdentity`): falscher Schlüssel → `authentication_failed`.
    e2ee = await NexusE2EE.create({ api: apiClient, backend, masterKey });
  } catch (cause) {
    // Wichtig: Store schließen, bevor ein evtl. Orphan-Reset löschen will.
    closeActiveBackend();
    if (isAuthFailure(cause)) {
      if (mode === 'setup' && !hasStoredSalt()) throw new OrphanedKeyStoreError();
      throw new WrongPassphraseError();
    }
    throw cause;
  }

  try {
    // Salt jetzt persistieren: Store ist entschlüsselbar, selbst wenn der
    // anschließende Key-Upload scheitert (dann greift beim nächsten Versuch
    // `unlock` mit derselben Passphrase und wiederholt `bootstrap()`).
    persistSalt?.();

    // Desync-Erkennung VOR bootstrap(): gleiche Installation (deviceId) mit
    // neuer/fehlender E2EE-Identität (z. B. IndexedDB evictet, Salt blieb).
    const previousFingerprint = storage()?.getItem(E2EE_IDENTITY_STORAGE_KEY) ?? null;
    const currentFingerprint = readIdentityFingerprint(e2ee);

    // Abbruch auch bei `currentFingerprint === null` (leerer Store): sonst
    // würden neue Prekeys unter der alten Device-ID hochgeladen.
    if (previousFingerprint !== null && currentFingerprint !== previousFingerprint) {
      await abortIdentityTakeover();
    }

    const { identityFingerprint } = await e2ee.bootstrap();
    persistIdentityFingerprint(identityFingerprint);

    instance = e2ee;
    instanceFingerprint = identityFingerprint;
    return e2ee;
  } catch (cause) {
    // Kein offener Handle/Instanz nach Fehlschlag (z. B. Key-Upload 500).
    closeActiveBackend();
    e2ee.lock();
    throw cause;
  }
}

/** Vorhandenen Salt nutzen; falsche Passphrase → `WrongPassphraseError`. */
export async function unlockE2EE(passphrase: string): Promise<NexusE2EE> {
  const salt = readStoredSalt();
  if (salt === null) {
    throw new E2EEUnavailableError('Kein Salt vorhanden — bitte zuerst einrichten.');
  }
  return openWithSalt(passphrase, salt, 'unlock');
}

/**
 * Ersteinrichtung: Passphrase min. 12 Zeichen. Neuer 16-B-Salt wird **nach**
 * erfolgreichem Store-Read und **vor** `bootstrap()` persistiert.
 */
export async function setupE2EE(passphrase: string): Promise<NexusE2EE> {
  const lengthError = validatePassphrase(passphrase);
  if (lengthError !== null) throw new E2EEUnavailableError(lengthError);

  // Existierenden Salt NICHT überschreiben (sonst wären alte Daten verloren).
  const existing = readStoredSalt();
  if (existing !== null) {
    return openWithSalt(passphrase, existing, 'unlock');
  }

  const salt = generateMasterKeySalt();
  return openWithSalt(passphrase, salt, 'setup', () => writeStoredSalt(salt));
}

/**
 * Instanz verwerfen; IndexedDB bleibt verschlüsselt, Salt bleibt.
 * Ruft zusätzlich `e2ee.lock()` auf (leert entschlüsselte Caches im SDK) und
 * schließt den offenen IndexedDB-Handle.
 */
export function lockE2EE(): void {
  const current = instance;
  instance = null;
  instanceFingerprint = null;
  current?.lock();
  closeActiveBackend();
}

/** `indexedDB.deleteDatabase` als Promise inkl. `onblocked`-Behandlung. */
function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      resolve();
      return;
    }
    let settled = false;
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(request.error ?? new Error('Löschen der lokalen E2EE-Daten fehlgeschlagen.'));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new E2EEUnavailableError(RESET_BLOCKED_MESSAGE));
    };
  });
}

/**
 * Löscht lokale E2EE-Daten (verschlüsselter Key-Store + Salt) unwiderruflich.
 * Server-Ciphertext bleibt bestehen, ist auf diesem Gerät aber nicht mehr
 * lesbar. Der Aufrufer sollte danach den UI-State zurücksetzen/neu laden.
 */
export async function resetLocalE2EE(): Promise<void> {
  // Handle zuerst schließen, sonst blockiert die offene Verbindung das Löschen.
  lockE2EE();
  try {
    await deleteDatabase(E2EE_DB_NAME);
  } finally {
    storage()?.removeItem(E2EE_SALT_STORAGE_KEY);
    storage()?.removeItem(E2EE_IDENTITY_STORAGE_KEY);
  }
  // Neue Installation = neues Gerät: sonst entstünde unter der alten
  // Device-ID eine neue E2EE-Identität (Multi-Device-Bug).
  resetInstallId();
  // Sitzung beenden, damit die nächste Anmeldung ein neues Gerät anlegt.
  // Best effort: ein Fehler darf den lokalen Reset nicht blockieren.
  try {
    await apiClient.logout();
  } catch {
    // Offline/abgelaufen → lokale Daten sind bereits gelöscht.
  }
}
