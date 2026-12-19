import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useT } from '../i18n/I18nProvider';
import { Button } from '../components/ui';
import {
  CheckIcon,
  CloseIcon,
  KeyIcon,
  MessageIcon,
  UsersIcon,
} from '../components/icons';
import {
  readLastKeyBackupForAccount,
  SECURITY_META_CHANGED_EVENT,
} from '../lib/securityDashboard';
import {
  completeOnboarding,
  markOnboardingBackupResolved,
  readOnboardingState,
  type OnboardingState,
} from '../lib/onboarding';
import {
  dismissBackupReminder,
  markBackupReminderPending,
} from '../chat/BackupReminder';

export interface OnboardingCoachProps {
  /** Konversationsliste geladen (ohne Fehler)? Sonst noch nichts entscheiden. */
  conversationsReady: boolean;
  /** Bestandsnutzer mit vorhandenen Chats sehen das Onboarding nicht. */
  hasConversations: boolean;
  /** Öffnet den bestehenden „Neue Konversation“-Dialog. */
  onOpenNewConversation: () => void;
}

/**
 * Onboarding nach der ersten Anmeldung/Registrierung:
 *
 *  1. Backup-Hinweis (schließbar, CTA in den bestehenden Key-Backup-Flow unter
 *     Einstellungen → Sicherheit). Verschwindet dauerhaft nach Backup oder Skip.
 *  2. Danach einmalig die „Alles bereit“-Checkliste mit ersten Schritten.
 *
 * Bestandsnutzer (Session ohne Start-Markierung, vorhandene Konversationen)
 * sehen nichts; vorhandene Konversationen schließen ein offenes Onboarding still.
 */
export function OnboardingCoach({
  conversationsReady,
  hasConversations,
  onOpenNewConversation,
}: OnboardingCoachProps): ReactNode {
  const t = useT();
  const [state, setState] = useState<OnboardingState | null>(() => readOnboardingState());
  const [hasBackup, setHasBackup] = useState(() => readLastKeyBackupForAccount() !== null);

  const active = state !== null && state.completedAt === null;

  useEffect(() => {
    function refresh(): void {
      setState(readOnboardingState());
      setHasBackup(readLastKeyBackupForAccount() !== null);
    }
    window.addEventListener(SECURITY_META_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(SECURITY_META_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  // Bestandsnutzer mit vorhandenen Chats: still abschließen, nichts anzeigen.
  // Ergebnis direkt übernehmen (nicht neu aus localStorage lesen): Wenn der
  // Write scheitert (z. B. Quota), bleibt der lokale Zustand trotzdem final
  // und der Effekt läuft nicht in einer Schleife.
  useEffect(() => {
    if (!active || !conversationsReady || !hasConversations) return;
    const next = completeOnboarding();
    // Bei still abgeschlossenem Onboarding mit offenem Backup übernimmt die
    // kompakte Legacy-Leiste den Hinweis (statt ihn zu unterdrücken).
    if (next?.backup === 'pending') {
      markBackupReminderPending();
    } else {
      dismissBackupReminder();
    }
    setState(next);
  }, [active, conversationsReady, hasConversations]);

  // Backup wurde inzwischen erstellt (z. B. in den Einstellungen): Hinweis
  // auflösen und zur „Alles bereit“-Checkliste wechseln.
  useEffect(() => {
    if (!active || !conversationsReady || hasConversations) return;
    if (state.backup !== 'pending' || !hasBackup) return;
    dismissBackupReminder();
    setState(markOnboardingBackupResolved('done'));
  }, [active, conversationsReady, hasConversations, state, hasBackup]);

  if (!active || !conversationsReady || hasConversations) return null;

  function finish(): void {
    setState(completeOnboarding());
  }

  function skipBackup(): void {
    // Die ältere Inline-Erinnerung nicht parallel aufpoppen lassen.
    dismissBackupReminder();
    setState(markOnboardingBackupResolved('skipped'));
  }

  if (state.backup === 'pending') {
    return (
      <section
        data-testid="onboarding-backup"
        aria-labelledby="onboarding-backup-title"
        className="border-b border-nx-border bg-nx-accent-soft px-3 py-2.5 text-nx-text sm:px-4"
      >
        <div className="flex items-start gap-2.5">
          <span
            aria-hidden
            className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-[var(--nx-radius-control)] border border-nx-accent-border bg-nx-surface text-nx-accent"
          >
            <KeyIcon size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <h2
              id="onboarding-backup-title"
              className="text-xs font-semibold leading-snug text-nx-text"
            >
              {t('onboarding.backup.title')}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {t('onboarding.backup.body')}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Link
                data-testid="onboarding-backup-cta"
                to="/settings?section=security"
                className="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-[var(--nx-radius-control)] border border-nx-accent-border bg-nx-surface px-2.5 py-1.5 text-xs font-medium text-nx-text transition hover:brightness-110"
              >
                <KeyIcon size={13} />
                {t('onboarding.backup.action')}
              </Link>
              <button
                type="button"
                data-testid="onboarding-backup-dismiss"
                onClick={skipBackup}
                className="focus-ring inline-flex min-h-9 items-center rounded-[var(--nx-radius-control)] px-2 py-1.5 text-xs font-medium text-nx-muted transition hover:bg-nx-hover hover:text-nx-text"
              >
                {t('onboarding.backup.dismiss')}
              </button>
            </div>
          </div>
          <button
            type="button"
            data-testid="onboarding-backup-close"
            aria-label={t('onboarding.backup.closeAria')}
            title={t('onboarding.backup.closeAria')}
            onClick={skipBackup}
            className="focus-ring grid size-9 shrink-0 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted transition hover:bg-nx-hover hover:text-nx-text"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      </section>
    );
  }

  return (
    <section
      data-testid="onboarding-ready"
      aria-labelledby="onboarding-ready-title"
      className="border-b border-nx-border bg-nx-surface-2 px-3 py-2.5 text-nx-text sm:px-4"
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden
          className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-[var(--nx-radius-control)] border border-nx-success-border bg-nx-success-soft text-nx-success"
        >
          <CheckIcon size={15} />
        </span>
        <div className="min-w-0 flex-1">
          <h2
            id="onboarding-ready-title"
            className="text-xs font-semibold leading-snug text-nx-text"
          >
            {t('onboarding.ready.title')}
          </h2>
          <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
            {t('onboarding.ready.body')}
          </p>
          <ul className="mt-1.5 space-y-1 text-xs leading-relaxed text-nx-muted">
            <li className="flex items-start gap-1.5">
              <CheckIcon size={13} className="mt-0.5 shrink-0 text-nx-success" />
              <span>{t('onboarding.ready.e2ee')}</span>
            </li>
            <li className="flex items-start gap-1.5">
              <MessageIcon size={13} className="mt-0.5 shrink-0 text-nx-faint" />
              <span>{t('onboarding.ready.conversation')}</span>
            </li>
            <li className="flex items-start gap-1.5">
              <UsersIcon size={13} className="mt-0.5 shrink-0 text-nx-faint" />
              <span>{t('onboarding.ready.contacts')}</span>
            </li>
          </ul>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              data-testid="onboarding-ready-new"
              className="min-h-9 px-2.5 py-1.5 text-xs"
              onClick={() => {
                finish();
                onOpenNewConversation();
              }}
            >
              {t('onboarding.ready.newConversation')}
            </Button>
            <Link
              data-testid="onboarding-ready-directory"
              to="/directory"
              onClick={finish}
              className="focus-ring inline-flex min-h-9 items-center rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface px-2.5 py-1.5 text-xs font-medium text-nx-text transition hover:bg-nx-surface-3"
            >
              {t('onboarding.ready.directory')}
            </Link>
            <button
              type="button"
              data-testid="onboarding-ready-dismiss"
              onClick={finish}
              className="focus-ring inline-flex min-h-9 items-center rounded-[var(--nx-radius-control)] px-2 py-1.5 text-xs font-medium text-nx-muted transition hover:bg-nx-hover hover:text-nx-text"
            >
              {t('onboarding.ready.done')}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
