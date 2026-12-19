/**
 * Lokale Sicherheits-Metadaten für das Sicherheits-Dashboard.
 *
 * Hier landen ausschließlich **Client-Beobachtungen**, keine Serverwahrheit:
 *  - erste Sichtung des Identity-Fingerprints (Alter der lokalen Identität),
 *  - Zeitpunkt der letzten Key-Sicherung,
 *  - Zeitpunkt der letzten vom Client ausgelösten Key-Rotation.
 *
 * Fehlt ein Wert, bleibt er `null` — es wird bewusst nichts geschätzt.
 * Die Daten liegen in `localStorage` und verlassen das Gerät nie.
 */
import { accountScopeId } from './accountScope';

/** `{ fingerprint, firstSeenAt }` der zuerst gesehenen lokalen Identität. */
export const IDENTITY_FIRST_SEEN_KEY = 'nexus.e2ee.identity.firstSeen';
/** ISO-Zeitstempel der letzten Key-Sicherung. */
export const LAST_KEY_BACKUP_KEY = 'nexus.security.lastKeyBackupAt';
/** Kontogebundene Zuordnung `scope → ISO-Zeitstempel` der letzten Key-Sicherung. */
export const LAST_KEY_BACKUP_SCOPES_KEY = 'nexus.security.lastKeyBackupByScope.v1';
/** ISO-Zeitstempel der letzten vom Client ausgelösten Key-Rotation. */
export const LAST_KEY_ROTATION_KEY = 'nexus.security.lastKeyRotationAt';

/** Ab diesem Alter wird die Rotation dezent erinnert. */
export const ROTATION_REMINDER_DAYS = 60;
/** Backup gilt bis zu diesem Alter als frisch. */
export const BACKUP_FRESH_DAYS = 30;
/** Ab diesem Alter gilt ein Backup als überfällig. */
export const BACKUP_STALE_DAYS = 90;

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Wird nach jeder Änderung der Metadaten gefeuert (Dashboard aktualisiert sich). */
export const SECURITY_META_CHANGED_EVENT = 'nexus:security-meta-changed';

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function emitChanged(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new Event(SECURITY_META_CHANGED_EVENT));
  } catch {
    // Kein Event-System (z. B. Test-Harness) → Aufrufer liest neu.
  }
}

function readStoredIso(key: string): string | null {
  try {
    const raw = storage()?.getItem(key);
    if (raw === null || raw === undefined) return null;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? raw : null;
  } catch {
    return null;
  }
}

function writeStoredIso(key: string, iso: string): void {
  try {
    storage()?.setItem(key, iso);
  } catch {
    // Privater Modus/blockierter Speicher → Metadatum nur in dieser Sitzung.
  }
  emitChanged();
}

interface IdentityFirstSeen {
  fingerprint: string;
  firstSeenAt: string;
}

function readIdentityFirstSeenRaw(): IdentityFirstSeen | null {
  try {
    const raw = storage()?.getItem(IDENTITY_FIRST_SEEN_KEY);
    if (raw === null || raw === undefined) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const fingerprint = record['fingerprint'];
    const firstSeenAt = record['firstSeenAt'];
    if (typeof fingerprint !== 'string' || fingerprint === '') return null;
    if (typeof firstSeenAt !== 'string' || !Number.isFinite(Date.parse(firstSeenAt))) return null;
    return { fingerprint, firstSeenAt };
  } catch {
    return null;
  }
}

/**
 * Merkt sich den ersten Zeitpunkt des aktuellen Fingerprints.
 *
 * Ändert sich der Fingerprint (neues Gerät, gelöschter Store), beginnt das
 * Alter neu — die alte Beobachtung wäre eine Lüge. Liefert den ISO-Zeitstempel
 * der ersten Sichtung oder `null` ohne Fingerprint.
 */
export function noteIdentityFingerprint(
  fingerprint: string | null,
  now: Date = new Date(),
): string | null {
  if (fingerprint === null || fingerprint === '') return null;
  const existing = readIdentityFirstSeenRaw();
  if (existing !== null && existing.fingerprint === fingerprint) return existing.firstSeenAt;
  const firstSeenAt = now.toISOString();
  try {
    storage()?.setItem(
      IDENTITY_FIRST_SEEN_KEY,
      JSON.stringify({ fingerprint, firstSeenAt } satisfies IdentityFirstSeen),
    );
  } catch {
    // Nicht persistierbar → Alter bleibt unbekannt.
  }
  emitChanged();
  return firstSeenAt;
}

/** Erste Sichtung des Fingerprints; `null`, wenn keiner oder ein anderer gespeichert ist. */
export function readIdentityFirstSeen(fingerprint: string | null): string | null {
  if (fingerprint === null || fingerprint === '') return null;
  const existing = readIdentityFirstSeenRaw();
  if (existing === null || existing.fingerprint !== fingerprint) return null;
  return existing.firstSeenAt;
}

/** Sicherung erfolgreich erstellt (Download der lokalen Backup-Datei). */
export function markKeyBackupCreated(now: Date = new Date()): string {
  const iso = now.toISOString();
  // Zusätzlich kontogebunden ablegen, damit andere Nutzer auf demselben
  // Browser die Sicherung nicht als ihre eigene werten. Vor dem Event schreiben,
  // damit Listener sofort den passenden Konto-Stand sehen.
  const scope = accountScopeId();
  if (scope !== null) {
    try {
      const raw = storage()?.getItem(LAST_KEY_BACKUP_SCOPES_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      const map: Record<string, string> =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? { ...(parsed as Record<string, string>) }
          : {};
      map[scope] = iso;
      storage()?.setItem(LAST_KEY_BACKUP_SCOPES_KEY, JSON.stringify(map));
    } catch {
      // Nicht persistierbar → nur der globale Dashboard-Zeitstempel bleibt.
    }
  }
  writeStoredIso(LAST_KEY_BACKUP_KEY, iso);
  return iso;
}

export function readLastKeyBackup(): string | null {
  return readStoredIso(LAST_KEY_BACKUP_KEY);
}

/** Letzte Key-Sicherung des aktuellen Kontos/Server-Scopes; `null` ohne Scope. */
export function readLastKeyBackupForAccount(
  scope: string | null = accountScopeId(),
): string | null {
  if (scope === null) return null;
  try {
    const raw = storage()?.getItem(LAST_KEY_BACKUP_SCOPES_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const value = (parsed as Record<string, unknown>)[scope];
    if (typeof value !== 'string') return null;
    return Number.isFinite(Date.parse(value)) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Rotation wurde vom Client erfolgreich ausgelöst (z. B. andere Sitzungen
 * beendet → Server erhöht die Key-Epoche).
 */
export function recordKeyRotation(now: Date = new Date()): string {
  const iso = now.toISOString();
  writeStoredIso(LAST_KEY_ROTATION_KEY, iso);
  return iso;
}

export function readLastKeyRotation(): string | null {
  return readStoredIso(LAST_KEY_ROTATION_KEY);
}

/** Ganze Tage seit `iso`; `null` bei fehlendem/ungültigem Wert. */
export function daysSince(iso: string | null, now: Date = new Date()): number | null {
  if (iso === null) return null;
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return null;
  const diff = now.getTime() - then;
  if (diff < 0) return 0;
  return Math.floor(diff / DAY_MS);
}

export type BackupAge = 'never' | 'fresh' | 'due' | 'stale';

/** Altersklasse der letzten Sicherung (für die Ampel). */
export function backupAge(iso: string | null, now: Date = new Date()): BackupAge {
  const days = daysSince(iso, now);
  if (days === null) return 'never';
  if (days <= BACKUP_FRESH_DAYS) return 'fresh';
  return days <= BACKUP_STALE_DAYS ? 'due' : 'stale';
}

/** Rotationserinnerung fällig? Nur mit belastbarem Zeitstempel. */
export function rotationReminderDue(
  iso: string | null,
  now: Date = new Date(),
  thresholdDays: number = ROTATION_REMINDER_DAYS,
): boolean {
  const days = daysSince(iso, now);
  return days !== null && days >= thresholdDays;
}

/** Nur für Tests: alle Sicherheits-Metadaten entfernen. */
export function resetSecurityMetaForTests(): void {
  try {
    const store = storage();
    store?.removeItem(IDENTITY_FIRST_SEEN_KEY);
    store?.removeItem(LAST_KEY_BACKUP_KEY);
    store?.removeItem(LAST_KEY_BACKUP_SCOPES_KEY);
    store?.removeItem(LAST_KEY_ROTATION_KEY);
  } catch {
    // egal
  }
  emitChanged();
}
