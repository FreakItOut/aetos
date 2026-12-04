import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n/I18nProvider';
import { CloseIcon } from '../components/icons';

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

/**
 * Dezenter, dismissbarer Hinweis nach dem ersten Setup: ein Backup kann nur
 * von einem entsperrten Gerät eingespielt werden.
 */
export function BackupReminder(): ReactNode {
  const t = useT();
  const [visible, setVisible] = useState(() => {
    try {
      return storage()?.getItem(BACKUP_REMINDER_KEY) === BACKUP_REMINDER_PENDING;
    } catch {
      return false;
    }
  });

  if (!visible) return null;

  return (
    <div
      data-testid="backup-reminder"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-nx-accent-border bg-nx-accent-soft px-3 py-2 text-xs text-nx-text sm:px-4"
    >
      <p className="min-w-0 flex-1 leading-relaxed">
        <span className="font-semibold">{t('backupReminder.title')}</span>{' '}
        {t('backupReminder.body')}
      </p>
      <div className="flex shrink-0 items-center gap-1">
        <Link
          to="/settings"
          className="focus-ring rounded-lg border border-nx-accent-border bg-nx-accent-soft px-2.5 py-1 font-medium text-nx-text transition hover:brightness-110"
        >
          {t('backupReminder.link')}
        </Link>
        <button
          type="button"
          aria-label={t('backupReminder.dismiss')}
          title={t('backupReminder.dismissTitle')}
          className="focus-ring grid size-7 place-items-center rounded-lg text-nx-muted hover:bg-white/10 hover:text-nx-text"
          onClick={() => {
            dismissBackupReminder();
            setVisible(false);
          }}
        >
          <CloseIcon size={13} />
        </button>
      </div>
    </div>
  );
}
