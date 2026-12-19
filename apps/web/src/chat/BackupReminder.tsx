import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n/I18nProvider';
import { CloseIcon, DownloadIcon } from '../components/icons';
import {
  markOnboardingBackupResolved,
  ONBOARDING_CHANGED_EVENT,
  readOnboardingState,
} from '../lib/onboarding';
import {
  readLastKeyBackupForAccount,
  SECURITY_META_CHANGED_EVENT,
} from '../lib/securityDashboard';
import {
  BACKUP_REMINDER_CHANGED_EVENT,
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
 * Sichtbarkeit der kompakten Legacy-Leiste:
 *  - Kein Onboarding-State (Bestandsnutzer/Legacy): Legacy-Schlüssel pending.
 *  - Aktives Onboarding (nicht abgeschlossen): neuer OnboardingCoach übernimmt.
 *  - Still abgeschlossen mit `backup === 'pending'`: kompakte Leiste zeigen,
 *    solange der Legacy-Schlüssel pending ist und noch kein Backup existiert.
 *  - Backup aufgelöst/Onboarding abgeschlossen: dauerhaft versteckt.
 */
function computeVisible(): boolean {
  const onboarding = readOnboardingState();
  if (onboarding === null) return isBackupReminderPending();
  const silentCompletedPending =
    onboarding.completedAt !== null && onboarding.backup === 'pending';
  if (!silentCompletedPending) return false;
  if (readLastKeyBackupForAccount() !== null) return false;
  return isBackupReminderPending();
}

/**
 * Dezenter, dismissbarer Hinweis nach dem ersten Setup: ein Backup kann nur
 * von einem entsperrten Gerät eingespielt werden.
 */
export function BackupReminder(): ReactNode {
  const t = useT();
  const [visible, setVisible] = useState(() => computeVisible());
  const resolvingRef = useRef(false);

  useEffect(() => {
    function refresh(): void {
      const onboarding = readOnboardingState();
      if (
        onboarding !== null &&
        onboarding.completedAt !== null &&
        onboarding.backup === 'pending' &&
        readLastKeyBackupForAccount() !== null
      ) {
        // Backup wurde inzwischen (z. B. in den Einstellungen) erstellt:
        // Zustand kontogebunden auflösen; Guard verhindert Rekursion, falls
        // der Storage-Write fehlschlägt.
        if (resolvingRef.current) {
          setVisible(false);
          return;
        }
        resolvingRef.current = true;
        markOnboardingBackupResolved('done');
        dismissBackupReminder();
        resolvingRef.current = false;
        setVisible(false);
        return;
      }
      setVisible(computeVisible());
    }

    refresh();
    window.addEventListener(ONBOARDING_CHANGED_EVENT, refresh);
    window.addEventListener(BACKUP_REMINDER_CHANGED_EVENT, refresh);
    window.addEventListener(SECURITY_META_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(ONBOARDING_CHANGED_EVENT, refresh);
      window.removeEventListener(BACKUP_REMINDER_CHANGED_EVENT, refresh);
      window.removeEventListener(SECURITY_META_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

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
            markOnboardingBackupResolved('skipped');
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
