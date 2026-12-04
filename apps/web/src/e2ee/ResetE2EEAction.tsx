import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Input } from '../components/ui';
import { useT } from '../i18n/I18nProvider';

/**
 * Gefahrenzone-Aktion: löscht lokale E2EE-Daten erst nach expliziter
 * Textbestätigung. Wiederverwendet im Unlock-/Setup-Screen und in den
 * Einstellungen.
 */
export function ResetE2EEAction({ onReset }: { onReset: () => Promise<void> }): ReactNode {
  const t = useT();
  const confirmWord = t('resetE2EE.confirmWord');
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (text !== confirmWord) return;
    setBusy(true);
    setError(null);
    try {
      await onReset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('resetE2EE.error'));
    } finally {
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <Button variant="danger" onClick={() => setConfirming(true)}>
        {t('resetE2EE.action')}
      </Button>
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 rounded-lg border border-nx-danger-border bg-nx-danger-soft p-3">
      <p className="text-sm text-nx-danger">{t('resetE2EE.warning')}</p>
      <p className="text-xs text-nx-danger/90">{t('resetE2EE.loginRequired')}</p>
      <Input
        label={t('resetE2EE.confirmLabel', { word: confirmWord })}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={confirmWord}
        autoComplete="off"
        disabled={busy}
        autoFocus
      />
      {error !== null ? <Alert>{error}</Alert> : null}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setConfirming(false);
            setText('');
            setError(null);
          }}
        >
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="danger" pending={busy} disabled={text !== confirmWord}>
          {t('resetE2EE.submit')}
        </Button>
      </div>
    </form>
  );
}
