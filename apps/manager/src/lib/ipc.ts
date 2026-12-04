/**
 * Tauri-2-IPC des Nexus Server Control Centers.
 * Die Kommandos/Events sind gemockt in Tests; außerhalb der App wirft
 * `invoke` einen verständlichen Fehler statt still zu scheitern.
 */

import type { AuditPage, AuditQuery } from './audit';

export type Mode = 'local' | 'lan' | 'public' | 'tailscale' | 'native';

export type NativeNetwork = 'local' | 'lan' | 'tailscale' | 'public';

export interface NativeConfig {
  network: NativeNetwork;
  lanHost?: string | undefined;
  domain?: string | undefined;
  acmeEmail?: string | undefined;
  tailscale?: { host?: string | undefined; ip?: string | undefined; useCert?: boolean | undefined } | undefined;
  ports?: { http: number; https: number } | undefined;
}

/** Aktuell konfigurierter Betriebsmodus (Backend). */
export function getMode(): Promise<Mode> {
  return call<Mode>('getMode');
}

export interface EnvProbe {
  windows: { version: string; arch: string; elevated: boolean };
  docker: { installed: boolean; running: boolean; version: string | null; compose: string | null };
  wsl: { installed: boolean; version: string | null; virtualizationEnabled: boolean | null };
  ports: { http: boolean; https: boolean; livekitTcp: boolean; turnUdp: boolean };
  server: { dir: string; installed: boolean; configured: boolean; running: boolean; mode?: Mode | undefined };
}

export interface ServerConfig {
  mode: Mode;
  domain?: string | undefined;
  acmeEmail?: string | undefined;
  lanHost?: string | undefined;
  ports: { http: number; https: number };
  registrationOpen: boolean;
  livekit: { enabled: boolean };
  dataDir: string;
  tailscale?: { host?: string | undefined; ip?: string | undefined; useCert?: boolean | undefined } | undefined;
  native?: NativeConfig | undefined;
}

export interface ServiceStatus {
  name: string;
  state: 'running' | 'exited' | 'starting' | 'unknown';
  health: 'healthy' | 'unhealthy' | 'none' | 'starting';
}

export interface SetupProgress {
  step: string;
  message: string;
  percent: number;
}

export interface Pairing {
  url: string;
  deepLink: string;
  qrPngDataUrl: string;
}

export interface AdminUser {
  id: string;
  handle: string;
  displayName: string;
  isAdmin: boolean;
  isDisabled: boolean;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface AdminStats {
  users: number;
  disabledUsers: number;
  conversations: number;
  messages: number;
  activeSessions: number;
  storageBytes: number | null;
}

export interface UsersPage {
  users: AdminUser[];
  nextCursor: string | null;
}

export interface BackupInfo {
  id: string;
  createdAt: string;
  sizeBytes: number;
  status: 'ok' | 'corrupt';
  version: string;
}

export interface BackupSchedule {
  enabled: boolean;
  time: string;
  keep: number;
}

export interface UpdateInfo {
  current: string;
  available: boolean;
  version?: string | undefined;
  notes?: string | undefined;
  signed?: boolean | undefined;
  verified?: boolean | undefined;
  unsignedAllowed?: boolean | undefined;
}

export interface TailscaleStatus {
  installed: boolean;
  running: boolean;
  hostname: string | null;
  ipv4: string | null;
  httpsEnabled: boolean | null;
}

export interface TailscaleCertResult {
  ok: boolean;
  certPath?: string | undefined;
  keyPath?: string | undefined;
  message: string;
}

// ── Systemzustand (Health-Panel) ──────────────────────────────────────────

/** Ampel-Zustand eines Health-Eintrags; die Bewertung passiert in `lib/health.ts`. */
export type HealthState = 'ok' | 'warn' | 'bad' | 'idle';

export interface CertHealth {
  path: string;
  present: boolean;
  daysRemaining: number | null;
  notAfter: string | null;
  error: string | null;
}

export interface HealthTailscale {
  installed: boolean;
  backendState: string | null;
  ip: string | null;
  hostname: string | null;
  error: string | null;
}

export interface LocalBackupHealth {
  root: string;
  present: boolean;
  id: string | null;
  ageHours: number | null;
  modifiedAt: string | null;
  error: string | null;
}

export interface OffsiteBackupHealth {
  logPath: string;
  target: string;
  present: boolean;
  file: string | null;
  ranAt: string | null;
  ageHours: number | null;
  fileExists: boolean;
  error: string | null;
}

export interface DiskHealth {
  name: string;
  totalBytes: number;
  freeBytes: number;
  freePercent: number;
  error: string | null;
}

export interface WatchdogHealth {
  logPath: string;
  lastLine: string | null;
  lastRestart: string | null;
  desktopFlag: boolean;
  flagPath: string;
  error: string | null;
}

export interface ServerHealth {
  url: string;
  reachable: boolean;
  statusCode: number | null;
  latencyMs: number | null;
  error: string | null;
}

export interface SystemHealth {
  checkedAt: string;
  cert: CertHealth;
  tailscale: HealthTailscale;
  localBackup: LocalBackupHealth;
  offsiteBackup: OffsiteBackupHealth;
  disks: DiskHealth[];
  watchdog: WatchdogHealth;
  server: ServerHealth;
}

export interface NativeProbe {
  supported: boolean;
  binariesInstalled: boolean;
  running: boolean;
  ports: { http?: number | undefined; [key: string]: number | undefined };
  firewallActive?: boolean | undefined;
  components?: NativeComponent[] | undefined;
  webUrl?: string | undefined;
}

export interface NativeComponent {
  name: string;
  version: string;
  installed: boolean;
}

export interface NativePrepareResult {
  ok: boolean;
  components: NativeComponent[];
}

export interface NativeService {
  name: string;
  state: string;
  health: string;
  pid: number | null;
}

export interface NativeStatus {
  running: boolean;
  services: NativeService[];
  firewallActive?: boolean | undefined;
  webUrl?: string | undefined;
}

export interface NativeStartResult {
  warnings?: string[] | undefined;
}

export interface NativeAutostartStatus {
  supported: boolean;
  enabled: boolean;
  taskName: string;
}

export interface NativeStartOptions {
  allowWithoutFirewall?: boolean | undefined;
}

export interface NativeAutostartStatus {
  supported: boolean;
  enabled: boolean;
  taskName: string;
}

export interface NativeAutostartResult {
  enabled: boolean;
}

export interface FirewallStatus {
  supported: boolean;
  rules: Array<{ name: string; enabled: boolean }>;
  active: boolean;
  warnings?: string[] | undefined;
}

export interface FirewallApplyResult {
  removedProgramRules: string[];
  warnings?: string[] | undefined;
}

interface TauriRuntime {
  core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
  event?: {
    listen?: (
      event: string,
      handler: (event: { payload: unknown }) => void,
    ) => Promise<() => void>;
  };
}

interface TauriInternals {
  invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback?: (callback: (event: unknown) => void, once?: boolean) => number;
}

function runtime(): TauriRuntime | null {
  const candidate = (globalThis as unknown as { __TAURI__?: TauriRuntime }).__TAURI__;
  return candidate ?? null;
}

function internals(): TauriInternals | null {
  const candidate = (globalThis as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return candidate ?? null;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const invoke = runtime()?.core?.invoke ?? internals()?.invoke;
  if (typeof invoke !== 'function') {
    throw new Error('Die App läuft außerhalb der Nexus-Server-App (IPC nicht verfügbar).');
  }
  return (await invoke(command, args ?? {})) as T;
}

export function probe(): Promise<EnvProbe> {
  return call<EnvProbe>('probe');
}

export function prepareServer(): Promise<void> {
  return call<void>('prepareServer');
}

export function writeConfig(config: ServerConfig): Promise<void> {
  return call<void>('writeConfig', { config });
}

/** Startet den Stack; Native liefert Warnungen (z. B. Start ohne Firewall). */
export function startStack(options: { allowWithoutFirewall?: boolean } = {}): Promise<string[]> {
  return call<string[]>('startStack', { allowWithoutFirewall: options.allowWithoutFirewall === true });
}

export function stopStack(): Promise<void> {
  return call<void>('stopStack');
}

export function restartStack(options: { allowWithoutFirewall?: boolean } = {}): Promise<void> {
  return call<void>('restartStack', { allowWithoutFirewall: options.allowWithoutFirewall === true });
}

export function stackStatus(): Promise<ServiceStatus[]> {
  return call<ServiceStatus[]>('stackStatus');
}

/** `readLogs` liefert je nach Backend String oder String-Array; hier vereinheitlicht. */
export function normalizeLogText(value: string | string[]): string {
  return Array.isArray(value) ? value.join('\n') : value;
}

export function readLogs(service: string, lines = 200): Promise<string> {
  return call<string | string[]>('readLogs', { service, lines }).then(normalizeLogText);
}

export function createAdmin(input: { handle: string; password: string }): Promise<void> {
  return call<void>('createAdmin', input);
}

export function pairing(): Promise<Pairing> {
  return call<Pairing>('pairing');
}

export function openExternal(url: string): Promise<void> {
  return call<void>('openExternal', { url });
}

/** Explorer auf dem Datenordner öffnen (lokaler Pfad, kein URL-Schema). */
export function openDataDir(): Promise<void> {
  return call<void>('openDataDir');
}

/** Lokale DEPLOYMENT-Dokumentation öffnen. */
export function openDocs(): Promise<void> {
  return call<void>('openDocs');
}

/** Kopiert die Caddy-Root-CA nach `<dataDir>/caddy-root.crt`; liefert den Pfad. */
export function exportCa(): Promise<string> {
  return call<string>('exportCa');
}

// ── Benutzer ──────────────────────────────────────────────────────────────

export function adminStats(): Promise<AdminStats> {
  return call<AdminStats>('adminStats');
}

export function listUsers(input: { query?: string; cursor?: string; limit?: number } = {}): Promise<UsersPage> {
  return call<UsersPage>('listUsers', input);
}

export function createUser(input: {
  handle: string;
  password: string;
  displayName?: string;
  isAdmin?: boolean;
}): Promise<{ user: AdminUser }> {
  return call<{ user: AdminUser }>('createUser', input);
}

export function updateUser(
  id: string,
  updates: { displayName?: string; isAdmin?: boolean; isDisabled?: boolean },
): Promise<{ user: AdminUser }> {
  return call<{ user: AdminUser }>('updateUser', { id, updates });
}

export function resetUserPassword(id: string, password: string, revokePasskeys = false): Promise<void> {
  return call<void>('resetUserPassword', { id, password, revokePasskeys });
}

export function revokeUserSessions(id: string): Promise<{ revoked: number }> {
  return call<{ revoked: number }>('revokeUserSessions', { id });
}

// ── Audit-Log ─────────────────────────────────────────────────────────────

/** Liest eine Audit-Log-Seite (neueste zuerst); Filter sind optional. */
export function auditLog(query: AuditQuery): Promise<AuditPage> {
  return call<AuditPage>('auditLog', { query });
}

// ── Einstellungen / Registrierung ─────────────────────────────────────────

export function getSettings(): Promise<{ registrationOpen: boolean }> {
  return call<{ registrationOpen: boolean }>('getSettings');
}

export function setRegistration(open: boolean): Promise<{ registrationOpen: boolean }> {
  return call<{ registrationOpen: boolean }>('setRegistration', { open });
}

// ── Backups ───────────────────────────────────────────────────────────────

export function createBackup(): Promise<BackupInfo> {
  return call<BackupInfo>('createBackup');
}

export function listBackups(): Promise<BackupInfo[]> {
  return call<BackupInfo[]>('listBackups');
}

export function restoreBackup(id: string): Promise<void> {
  return call<void>('restoreBackup', { id });
}

export function deleteBackup(id: string): Promise<void> {
  return call<void>('deleteBackup', { id });
}

export function getBackupSchedule(): Promise<BackupSchedule> {
  return call<BackupSchedule>('getBackupSchedule');
}

export function setBackupSchedule(schedule: BackupSchedule): Promise<void> {
  return call<void>('setBackupSchedule', {
    enabled: schedule.enabled,
    time: schedule.time,
    keep: schedule.keep,
  });
}

// ── Updates ───────────────────────────────────────────────────────────────

export function checkUpdate(): Promise<UpdateInfo> {
  return call<UpdateInfo>('checkUpdate');
}

export function applyUpdate(): Promise<void> {
  return call<void>('applyUpdate');
}

export function rollbackUpdate(): Promise<void> {
  return call<void>('rollbackUpdate');
}

// ── Firewall ──────────────────────────────────────────────────────────────

export function firewallStatus(): Promise<FirewallStatus> {
  return call<FirewallStatus>('firewallStatus');
}

export function applyFirewall(): Promise<FirewallApplyResult> {
  return call<FirewallApplyResult>('applyFirewall');
}

export function removeFirewall(): Promise<void> {
  return call<void>('removeFirewall');
}

// ── Tailscale ─────────────────────────────────────────────────────────────

export function tailscaleStatus(): Promise<TailscaleStatus> {
  return call<TailscaleStatus>('tailscaleStatus');
}

export function installTailscale(): Promise<void> {
  return call<void>('installTailscale');
}

export function tailscaleCert(): Promise<TailscaleCertResult> {
  return call<TailscaleCertResult>('tailscaleCert');
}

// ── Systemzustand ─────────────────────────────────────────────────────────

/** Liest Zertifikat, Tailscale, Backups, Datenträger, Watchdog und `readyz`. */
export function systemHealth(): Promise<SystemHealth> {
  return call<SystemHealth>('systemHealth');
}

/** Lokaler Health-Verlauf (max. 24 h, 1-Minuten-Takt) für die Sparklines. */
export interface HealthSample {
  at: string;
  diskCFreePercent: number | null;
  readyzLatencyMs: number | null;
  backupAgeHours: number | null;
  offsiteAgeHours: number | null;
}

export function healthHistory(): Promise<HealthSample[]> {
  return call<HealthSample[]>('healthHistory');
}

// ── Support-Bundle ────────────────────────────────────────────────────────

export interface SupportBundleInfo {
  path: string;
  sizeBytes: number;
  files: string[];
  createdAt: string;
}

/** Erzeugt ein redigiertes Support-ZIP im Datenordner. */
export function createSupportBundle(): Promise<SupportBundleInfo> {
  return call<SupportBundleInfo>('createSupportBundle');
}

/** Öffnet den Support-Bundle-Ordner im Explorer. */
export function openSupportFolder(): Promise<void> {
  return call<void>('openSupportFolder');
}

// ── Effektive Konfiguration (read-only) ───────────────────────────────────

export interface EffectiveConfig {
  mode: Mode;
  network: NativeNetwork;
  listenHost: string | null;
  baseUrl: string;
  httpPort: number;
  httpsPort: number;
  livekitEnabled: boolean;
  tailscaleHost: string | null;
  dataDir: string;
  registrationOpen: boolean;
  domain: string | null;
  acmeEmail: string | null;
  warnings: string[];
}

export function effectiveConfig(): Promise<EffectiveConfig> {
  return call<EffectiveConfig>('effectiveConfig');
}

// ── Wartungsaktionen ──────────────────────────────────────────────────────

/** Feste Whitelist; das Backend lehnt alles andere ab. */
export type OpsActionId =
  | 'backupNow'
  | 'offsiteBackup'
  | 'restoreDrill'
  | 'testAlert'
  | 'watchdog'
  | 'certRenew';

export interface OpsActionStatus {
  action: string;
  available: boolean;
  reason: string | null;
}

export interface OpsActionResult {
  action: string;
  ok: boolean;
  exitCode: number | null;
  output: string;
  timedOut: boolean;
  durationMs: number;
}

/** Prüft, welche Skripte/Voraussetzungen vorhanden sind (ohne Ausführung). */
export function opsActionsStatus(): Promise<OpsActionStatus[]> {
  return call<OpsActionStatus[]>('opsActionsStatus');
}

/** Führt genau eine freigegebene Aktion aus. */
export function runOpsAction(action: OpsActionId): Promise<OpsActionResult> {
  return call<OpsActionResult>('runOpsAction', { action });
}

// ── Native (ohne Docker) ──────────────────────────────────────────────────

export function nativeProbe(): Promise<NativeProbe> {
  return call<NativeProbe>('nativeProbe');
}

export function nativePrepare(): Promise<NativePrepareResult> {
  return call<NativePrepareResult>('nativePrepare');
}

export function nativeStart(options: NativeStartOptions = {}): Promise<NativeStartResult> {
  return call<NativeStartResult>('nativeStart', {
    allowWithoutFirewall: options.allowWithoutFirewall === true,
  });
}

export function nativeStop(): Promise<void> {
  return call<void>('nativeStop');
}

export function nativeRestart(options: NativeStartOptions = {}): Promise<void> {
  return call<void>('nativeRestart', {
    allowWithoutFirewall: options.allowWithoutFirewall === true,
  });
}

export function nativeStatus(): Promise<NativeStatus> {
  return call<NativeStatus>('nativeStatus');
}

export function nativeLogs(service: string, lines = 200): Promise<string[]> {
  return call<string[]>('nativeLogs', { service, lines });
}

/** Autostart-Task `Nexus Native Autostart` (per-user, ohne Admin). */
export function nativeAutostartStatus(): Promise<NativeAutostartStatus> {
  return call<NativeAutostartStatus>('nativeAutostartStatus');
}

export function setNativeAutostart(enabled: boolean): Promise<NativeAutostartResult> {
  return call<NativeAutostartResult>('setNativeAutostart', { enabled });
}

export function installDocker(): Promise<void> {
  return call<void>('installDocker');
}

export type ProgressEvent =
  | 'admin:progress'
  | 'backup:progress'
  | 'update:progress'
  | 'firewall:progress'
  | 'support:progress';

/** Abonniert ein Tauri-Event; gibt eine Unsubscribe-Funktion zurück. */
export function subscribeEvent(
  event: string,
  handler: (payload: unknown) => void,
): () => void {
  const tauri = runtime();
  const listen = tauri?.event?.listen;
  if (typeof listen === 'function') {
    let unsubscribe: (() => void) | null = null;
    let disposed = false;
    void listen(event, (payload) => handler(payload.payload)).then((off) => {
      if (disposed) off();
      else unsubscribe = off;
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }

  // Tauri-2-Internals (ohne `withGlobalTauri`): plugin:event|listen.
  const internalsApi = internals();
  const transformCallback = internalsApi?.transformCallback;
  const invoke = internalsApi?.invoke;
  if (typeof transformCallback !== 'function' || typeof invoke !== 'function') {
    return () => undefined;
  }
  let disposed = false;
  let eventId: number | null = null;
  const handlerId = transformCallback((raw) => {
    const payload = (raw as { payload?: unknown }).payload;
    handler(payload);
  });
  void invoke('plugin:event|listen', { event, target: { kind: 'Any' }, handler: handlerId })
    .then((id) => {
      if (typeof id === 'number') eventId = id;
      else if (typeof id === 'string' && /^\d+$/.test(id)) eventId = Number(id);
      if (disposed && eventId !== null) {
        void invoke('plugin:event|unlisten', { event, eventId });
      }
    })
    .catch(() => undefined);
  return () => {
    disposed = true;
    if (eventId !== null) void invoke('plugin:event|unlisten', { event, eventId });
  };
}
