/**
 * Persistenz der älteren Inline-Backup-Erinnerung
 * (`nexus.onboarding.backupReminder`). In ein eigenes Modul ausgelagert, damit
 * sowohl `BackupReminder.tsx` als auch das Onboarding den Legacy-Schlüssel
 * aufräumen können, ohne einen Zirkularimport zu erzeugen.
 */

/** Wird nach einem frisch eingerichteten E2EE-Setup gesetzt. */
export const BACKUP_REMINDER_KEY = 'nexus.onboarding.backupReminder';
export const BACKUP_REMINDER_PENDING = 'show';
export const BACKUP_REMINDER_DISMISSED = 'dismissed';

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

/** Nach neuem Setup einmalig zur Sicherung erinnern. */
export function markBackupReminderPending(): void {
  try {
    storage()?.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
  } catch {
    // Ignorieren — Erinnerung ist optional.
  }
}

export function dismissBackupReminder(): void {
  try {
    storage()?.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_DISMISSED);
  } catch {
    // Ignorieren.
  }
}

export function isBackupReminderPending(): boolean {
  try {
    return storage()?.getItem(BACKUP_REMINDER_KEY) === BACKUP_REMINDER_PENDING;
  } catch {
    return false;
  }
}
