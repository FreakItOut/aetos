import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Card, Input, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';
import { ResetE2EEAction } from '../e2ee/ResetE2EEAction';
import { markBackupReminderPending } from './BackupReminder';
import {
  E2EE_MIN_PASSPHRASE_LENGTH,
  ORPHANED_STORE_MESSAGE,
  WRONG_PASSPHRASE_MESSAGE,
} from '../lib/e2ee';

/**
 * E2EE-Entsperrung. Setup (noch kein Salt): Passphrase + Bestätigung,
 * min. 12 Zeichen. Unlock (Salt vorhanden): nur Passphrase.
 * Falsche Passphrase → „Passphrase falsch"; ein Store ohne Salt aus einem
 * abgebrochenen Setup → Orphan-Hinweis mit Reset.
 */
export function E2EEUnlockScreen(): ReactNode {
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
      setLocalError(`Passphrase muss mindestens ${E2EE_MIN_PASSPHRASE_LENGTH} Zeichen haben.`);
      return;
    }
    if (setupMode && passphrase !== confirmation) {
      setLocalError('Passphrasen stimmen nicht überein.');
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
        cause instanceof Error && cause.message ? cause.message : WRONG_PASSPHRASE_MESSAGE;
      setLocalError(message);
    }
  }

  // Unvollständiger Einrichtungsversuch: Store vorhanden, aber kein Salt.
  // Ohne Salt ist keine Entsperrung möglich → nur Reset.
  if (orphanedStore) {
    return (
      <div className="flex h-full items-center justify-center bg-zinc-950 px-4 py-10">
        <Card
          className="w-full max-w-md space-y-4"
          title="Lokale Schlüssel aus abgebrochener Einrichtung"
          description="Der lokale verschlüsselte Schlüsselspeicher existiert, aber der zugehörige Salt fehlt."
        >
          <Alert>{error ?? ORPHANED_STORE_MESSAGE}</Alert>
          <p className="text-sm text-zinc-400">
            Ein erneutes Einrichten mit einer neuen Passphrase ist nicht möglich, solange der alte
            Store existiert. Setze die lokalen E2EE-Daten zurück, um neu zu starten.
          </p>
          <ResetE2EEAction onReset={resetLocalData} />
        </Card>
      </div>
    );
  }

  const shownError = localError ?? error;

  return (
    <div className="flex h-full items-center justify-center bg-zinc-950 px-4 py-10">
      <Card
        className="w-full max-w-md"
        title={setupMode ? 'Ende-zu-Ende-Verschlüsselung einrichten' : 'Chat entsperren'}
        description={
          setupMode
            ? `Vergib eine Passphrase (min. ${E2EE_MIN_PASSPHRASE_LENGTH} Zeichen). Sie verlässt nie dieses Gerät; ohne sie sind die Schlüssel nicht zu entsperren.`
            : 'Gib deine Passphrase ein, um die lokalen Schlüssel zu entschlüsseln.'
        }
      >
        <form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
          {setupMode ? (
            <div className="rounded-lg border border-indigo-400/20 bg-indigo-500/5 px-3 py-2 text-xs leading-relaxed text-indigo-100/90">
              <p className="font-semibold">Bestehendes Gerät oder Backup?</p>
              <p className="mt-1">
                Zuerst auf einem bereits entsperrten Gerät entsperren und unter{' '}
                <strong>Einstellungen → Sicherung</strong> einspielen. Ein Backup kann erst nach dem
                Entsperren eingespielt werden — hier auf diesem Gerät startest du sonst eine neue,
                eigene E2EE-Identität.
              </p>
            </div>
          ) : null}
          <Input
            data-testid="e2ee-passphrase"
            label="Passphrase"
            type="password"
            autoComplete={setupMode ? 'new-password' : 'current-password'}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            placeholder={`Mindestens ${E2EE_MIN_PASSPHRASE_LENGTH} Zeichen`}
            required
            minLength={E2EE_MIN_PASSPHRASE_LENGTH}
            autoFocus
            disabled={unlocking}
          />
          {setupMode ? (
            <Input
              data-testid="e2ee-confirm"
              label="Passphrase bestätigen"
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder="Passphrase wiederholen"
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
                <Spinner /> {setupMode ? 'Richte ein …' : 'Entsperre …'}
              </>
            ) : setupMode ? (
              'Einrichten'
            ) : (
              'Entsperren'
            )}
          </Button>

          {setupMode ? (
            <p className="rounded-lg border border-sky-400/20 bg-sky-500/5 px-3 py-2 text-xs text-sky-200/90">
              Dieses Gerät erhält eine <strong>eigene E2EE-Identität</strong>. Bestehende Verläufe
              aus dem Browser werden <strong>nicht</strong> übernommen (Key-Backup/Transfer folgt).
            </p>
          ) : null}

          <p className="text-xs text-zinc-500">
            Schlüssel bleiben verschlüsselt im Browser (IndexedDB); der Server erhält nie deine
            Passphrase. {setupMode ? null : '„Sperren" verwirft die Sitzung im Speicher.'}
          </p>
        </form>
      </Card>
    </div>
  );
}
