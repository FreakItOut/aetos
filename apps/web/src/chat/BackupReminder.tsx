import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n/I18nProvider';
import { CloseIcon, DownloadIcon } from '../components/icons';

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
      className="flex items-center gap-2 border-b border-nx-accent-border bg-nx-accent-soft px-3 py-1.5 text-xs text-nx-text sm:px-4 sm:py-2"
    >
      <p
        data-testid="backup-reminder-body"
        className="line-clamp-2 min-w-0 flex-1 leading-snug sm:line-clamp-none sm:leading-relaxed"
      >
        <span className="font-semibold">{t('backupReminder.title')}</span>{' '}
        <span>{t('backupReminder.body')}</span>
      </p>
      <div className="flex shrink-0 items-center gap-1">
        <Link
          data-testid="backup-reminder-action"
          to="/settings"
          aria-label={t('backupReminder.link')}
          className="focus-ring inline-flex min-h-9 items-center gap-1 rounded-lg border border-nx-accent-border bg-nx-accent-soft px-2 py-1 font-medium text-nx-text transition hover:brightness-110 sm:min-h-0 sm:px-2.5"
        >
          <DownloadIcon size={14} />
          <span className="hidden sm:inline">{t('backupReminder.link')}</span>
          <span className="sm:hidden">{t('backupReminder.actionShort')}</span>
        </Link>
        <button
          type="button"
          data-testid="backup-reminder-dismiss"
          aria-label={t('backupReminder.dismiss')}
          title={t('backupReminder.dismissTitle')}
          className="focus-ring grid size-9 shrink-0 place-items-center rounded-lg text-nx-muted hover:bg-white/10 hover:text-nx-text sm:size-7"
          onClick={() => {
            dismissBackupReminder();
            setVisible(false);
          }}
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
