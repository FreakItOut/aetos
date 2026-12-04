import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Card, Input, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';
import { ResetE2EEAction } from '../e2ee/ResetE2EEAction';
import { markBackupReminderPending } from './BackupReminder';
import { E2EE_MIN_PASSPHRASE_LENGTH } from '../lib/e2ee';
import { useT } from '../i18n/I18nProvider';

/**
 * E2EE-Entsperrung. Setup (noch kein Salt): Passphrase + Bestätigung,
 * min. 12 Zeichen. Unlock (Salt vorhanden): nur Passphrase.
 * Falsche Passphrase → „Passphrase falsch"; ein Store ohne Salt aus einem
 * abgebrochenen Setup → Orphan-Hinweis mit Reset.
 */
export function E2EEUnlockScreen(): ReactNode {
  const t = useT();
  const { hasSalt, status, error, orphanedStore, unlock, setup, resetLocalData } = useE2EE();
  const setupMode = !hasSalt;

  const [passphrase, setPassphrase] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const unlocking = status === 'unlocking';

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setLocalError(null);
    if (passphrase.length < E2EE_MIN_PASSPHRASE_LENGTH) {
      setLocalError(t('e2ee.error.minLength', { min: E2EE_MIN_PASSPHRASE_LENGTH }));
      return;
    }
    if (setupMode && passphrase !== confirmation) {
      setLocalError(t('e2ee.error.mismatch'));
      return;
    }
    try {
      if (setupMode) {
        await setup(passphrase);
        // Einmalige, dismissbare Backup-Erinnerung nach neuem Setup.
        markBackupReminderPending();
      } else {
        await unlock(passphrase);
      }
      setPassphrase('');
      setConfirmation('');
    } catch (cause) {
      // Fehler kommt bereits verständlich aus dem Provider; kein Stacktrace.
      const message =
        cause instanceof Error && cause.message ? cause.message : t('e2ee.error.wrongPassphrase');
      setLocalError(message);
    }
  }

  // Unvollständiger Einrichtungsversuch: Store vorhanden, aber kein Salt.
  // Ohne Salt ist keine Entsperrung möglich → nur Reset.
  if (orphanedStore) {
    return (
      <div className="flex h-full items-center justify-center bg-nx-bg px-4 py-10">
        <Card
          className="w-full max-w-md space-y-4"
          title={t('e2ee.orphan.title')}
          description={t('e2ee.orphan.description')}
        >
          <Alert>{error ?? t('e2ee.error.orphanedStore')}</Alert>
          <p className="text-sm text-nx-muted">{t('e2ee.orphan.body')}</p>
          <ResetE2EEAction onReset={resetLocalData} />
        </Card>
      </div>
    );
  }

  const shownError = localError ?? error;

  return (
    <div className="flex h-full items-center justify-center bg-nx-bg px-4 py-10">
      <Card
        className="w-full max-w-md"
        title={setupMode ? t('e2ee.setup.title') : t('e2ee.unlock.title')}
        description={
          setupMode
            ? t('e2ee.setup.description', { min: E2EE_MIN_PASSPHRASE_LENGTH })
            : t('e2ee.unlock.description')
        }
      >
        <form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
          {setupMode ? (
            <div className="rounded-lg border border-nx-accent-border bg-nx-accent-soft px-3 py-2 text-xs leading-relaxed text-nx-text/90">
              <p className="font-semibold">{t('e2ee.existing.title')}</p>
              <p className="mt-1">{t('e2ee.existing.body')}</p>
            </div>
          ) : null}
          <Input
            data-testid="e2ee-passphrase"
            label={t('e2ee.passphrase')}
            type="password"
            autoComplete={setupMode ? 'new-password' : 'current-password'}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            placeholder={t('e2ee.placeholderMin', { min: E2EE_MIN_PASSPHRASE_LENGTH })}
            required
            minLength={E2EE_MIN_PASSPHRASE_LENGTH}
            autoFocus
            disabled={unlocking}
          />
          {setupMode ? (
            <Input
              data-testid="e2ee-confirm"
              label={t('e2ee.confirm')}
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder={t('e2ee.confirmPlaceholder')}
              required
              minLength={E2EE_MIN_PASSPHRASE_LENGTH}
              disabled={unlocking}
            />
          ) : null}

          {shownError ? <Alert>{shownError}</Alert> : null}

          <Button
            data-testid="e2ee-submit"
            type="submit"
            className="w-full"
            pending={unlocking}
            disabled={unlocking}
          >
            {unlocking ? (
              <>
                <Spinner />{' '}
                {setupMode ? t('e2ee.pending.setup') : t('e2ee.pending.unlock')}
              </>
            ) : setupMode ? (
              t('e2ee.submit.setup')
            ) : (
              t('e2ee.submit.unlock')
            )}
          </Button>

          {setupMode ? (
            <p className="rounded-lg border border-nx-info-border bg-nx-info-soft px-3 py-2 text-xs text-nx-info">
              {t('e2ee.identityNotice')}
            </p>
          ) : null}

          <p className="text-xs text-nx-muted">
            {t('e2ee.footer')} {setupMode ? null : t('e2ee.footer.lock')}
          </p>
        </form>
      </Card>
    </div>
  );
}
