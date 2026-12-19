import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n/I18nProvider';
import { CloseIcon, DownloadIcon } from '../components/icons';
import { readOnboardingState } from '../lib/onboarding';
import {
  BACKUP_REMINDER_DISMISSED,
  BACKUP_REMINDER_KEY,
  BACKUP_REMINDER_PENDING,
  dismissBackupReminder,
  isBackupReminderPending,
  markBackupReminderPending,
} from '../lib/backupReminder';

export {
  BACKUP_REMINDER_DISMISSED,
  BACKUP_REMINDER_KEY,
  BACKUP_REMINDER_PENDING,
  dismissBackupReminder,
  markBackupReminderPending,
};

/**
 * Dezenter, dismissbarer Hinweis nach dem ersten Setup: ein Backup kann nur
 * von einem entsperrten Gerät eingespielt werden.
 */
export function BackupReminder(): ReactNode {
  const t = useT();
  const [visible, setVisible] = useState(() => {
    // Sobald für das aktuelle Konto ein Onboarding-Zustand existiert (aktiv
    // oder abgeschlossen), übernimmt dieses den Backup-Hinweis. Die alte
    // Leiste darf danach auch bei einem erneuten Chat-Betreten nicht
    // wieder auftauchen.
    if (readOnboardingState() !== null) return false;
    return isBackupReminderPending();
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
          className="focus-ring grid size-9 shrink-0 place-items-center rounded-lg text-nx-muted hover:bg-nx-hover hover:text-nx-text sm:size-7"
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
