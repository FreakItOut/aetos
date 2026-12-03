import { useState, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Input } from '../components/ui';

const CONFIRM_WORD = 'ZURÜCKSETZEN';

/**
 * Gefahrenzone-Aktion: löscht lokale E2EE-Daten erst nach expliziter
 * Textbestätigung. Wiederverwendet im Unlock-/Setup-Screen und in den
 * Einstellungen.
 */
export function ResetE2EEAction({ onReset }: { onReset: () => Promise<void> }): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (text !== CONFIRM_WORD) return;
    setBusy(true);
    setError(null);
    try {
      await onReset();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Zurücksetzen fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  }

  if (!confirming) {
    return (
      <Button variant="danger" onClick={() => setConfirming(true)}>
        Lokale E2EE-Daten zurücksetzen
      </Button>
    );
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-3 rounded-lg border border-rose-400/20 bg-rose-500/5 p-3">
      <p className="text-sm text-rose-200">
        Achtung: Die lokalen Schlüssel und der bisherige Verlauf auf diesem Gerät werden
        <strong> unwiderruflich unlesbar</strong>. Der Server behält nur Ciphertext.
      </p>
      <p className="text-xs text-rose-200/80">
        Nach dem Zurücksetzen ist eine erneute Anmeldung erforderlich.
      </p>
      <Input
        label={`Zum Bestätigen „${CONFIRM_WORD}" eingeben`}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={CONFIRM_WORD}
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
          Abbrechen
        </Button>
        <Button type="submit" variant="danger" pending={busy} disabled={text !== CONFIRM_WORD}>
          Endgültig zurücksetzen
        </Button>
      </div>
    </form>
  );
}
