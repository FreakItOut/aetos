import { useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { Alert, Button, Input } from '../components/ui';
import { useE2EE } from './E2EEProvider';
import { KeyTransfer } from './KeyTransfer';
import {
  KEY_BACKUP_MAX_BYTES,
  KEY_BACKUP_TOO_LARGE_MESSAGE,
  createKeyBackup,
  restoreKeyBackup,
  validatePassphrase,
  type KeyBackupRestoreResult,
} from '../lib/e2ee';

const MISMATCH_MESSAGE = 'Passphrasen stimmen nicht überein.';
const NO_FILE_MESSAGE = 'Bitte eine Sicherungsdatei auswählen.';

/** Lokaler Download via Blob-URL (kein Server-Upload). */
function downloadTextFile(fileName: string, text: string): void {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Datei konnte nicht gelesen werden.'));
    reader.readAsText(file);
  });
}

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== '' ? cause.message : fallback;
}

export interface KeyBackupActionsProps {
  /** Testbarer Reload (Default: `window.location.reload()`). */
  onReload?: (() => void) | undefined;
}

/**
 * „Sicherung & Geräte-Umzug": lokale, passphrase-verschlüsselte Key-Backups.
 * Kein automatischer Upload; Restore füllt nur Lücken.
 */
export function KeyBackupActions({ onReload }: KeyBackupActionsProps = {}): ReactNode {
  const { status } = useE2EE();
  const ready = status === 'ready';
  const reload = onReload ?? (() => window.location.reload());

  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createNotice, setCreateNotice] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<KeyBackupRestoreResult | null>(null);

  async function submitCreate(event: FormEvent): Promise<void> {
    event.preventDefault();
    setCreateError(null);
    setCreateNotice(null);
    const lengthError = validatePassphrase(passphrase);
    if (lengthError !== null) {
      setCreateError(lengthError);
      return;
    }
    if (passphrase !== confirm) {
      setCreateError(MISMATCH_MESSAGE);
      return;
    }
    setCreateBusy(true);
    try {
      const { fileName, text } = await createKeyBackup(passphrase);
      downloadTextFile(fileName, text);
      setCreateNotice('Sicherung heruntergeladen.');
      setPassphrase('');
      setConfirm('');
    } catch (cause) {
      setCreateError(messageOf(cause, 'Sicherung konnte nicht erstellt werden.'));
    } finally {
      setCreateBusy(false);
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>): void {
    setImportError(null);
    setImportResult(null);
    setFile(event.target.files?.[0] ?? null);
  }

  async function submitImport(event: FormEvent): Promise<void> {
    event.preventDefault();
    setImportError(null);
    setImportResult(null);
    const lengthError = validatePassphrase(importPassphrase);
    if (lengthError !== null) {
      setImportError(lengthError);
      return;
    }
    if (file === null) {
      setImportError(NO_FILE_MESSAGE);
      return;
    }
    // Größe VOR dem Einlesen prüfen: riesige Datei darf den Tab nicht blockieren.
    if (file.size > KEY_BACKUP_MAX_BYTES) {
      setImportError(KEY_BACKUP_TOO_LARGE_MESSAGE);
      return;
    }
    setImportBusy(true);
    try {
      const text = await readFileText(file);
      const result = await restoreKeyBackup(text, importPassphrase);
      setImportResult(result);
      setImportPassphrase('');
      setFile(null);
    } catch (cause) {
      setImportError(messageOf(cause, 'Sicherung konnte nicht eingespielt werden.'));
    } finally {
      setImportBusy(false);
    }
  }

  return (
    <section className="space-y-4 border-t border-white/10 pt-4">
      <div>
        <p className="text-xs font-semibold tracking-wide text-zinc-400 uppercase">
          Sicherung &amp; Geräte-Umzug
        </p>
        <p className="mt-1 text-xs text-zinc-500">
          Verschlüsselte Sicherung des Verlaufs (Chats, Sitzungen, Sender-Keys) für ein neues
          Gerät. Die Datei bleibt lokal; es findet kein Upload statt.
        </p>
      </div>

      <form onSubmit={(event) => void submitCreate(event)} className="space-y-2">
        <p className="text-sm font-medium text-zinc-200">Sicherung erstellen</p>
        <Input
          label="Backup-Passphrase"
          type="password"
          data-testid="e2ee-backup-passphrase"
          value={passphrase}
          autoComplete="new-password"
          disabled={!ready || createBusy}
          onChange={(event) => setPassphrase(event.target.value)}
        />
        <Input
          label="Passphrase bestätigen"
          type="password"
          data-testid="e2ee-backup-confirm"
          value={confirm}
          autoComplete="new-password"
          disabled={!ready || createBusy}
          onChange={(event) => setConfirm(event.target.value)}
        />
        <p className="text-xs text-zinc-500">
          Diese Passphrase ist unabhängig vom Login und nicht wiederherstellbar.
        </p>
        {createError !== null ? <Alert>{createError}</Alert> : null}
        {createNotice !== null ? <Alert tone="success">{createNotice}</Alert> : null}
        <div className="flex justify-end">
          <Button
            type="submit"
            data-testid="e2ee-backup-create"
            pending={createBusy}
            disabled={!ready || createBusy}
          >
            Sicherung erstellen
          </Button>
        </div>
      </form>

      <form
        onSubmit={(event) => void submitImport(event)}
        className="space-y-2 border-t border-white/5 pt-3"
      >
        <p className="text-sm font-medium text-zinc-200">Sicherung einspielen</p>
        <Input
          label="Sicherungsdatei"
          type="file"
          accept=".json,application/json"
          data-testid="e2ee-backup-file"
          disabled={!ready || importBusy}
          onChange={onFileChange}
        />
        <Input
          label="Backup-Passphrase"
          type="password"
          data-testid="e2ee-backup-import-passphrase"
          value={importPassphrase}
          autoComplete="off"
          disabled={!ready || importBusy}
          onChange={(event) => setImportPassphrase(event.target.value)}
        />
        {importError !== null ? <Alert>{importError}</Alert> : null}
        {importResult !== null ? (
          <div className="space-y-2">
            <p className="text-sm text-emerald-200" data-testid="e2ee-backup-result">
              {importResult.imported} Einträge übernommen, {importResult.skipped} übersprungen
            </p>
            <p className="text-xs text-zinc-500">
              Seite neu laden, damit der Verlauf erscheint.
            </p>
            <div className="flex justify-end">
              <Button type="button" data-testid="e2ee-backup-reload" onClick={reload}>
                Neu laden
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex justify-end">
          <Button
            type="submit"
            data-testid="e2ee-backup-import"
            pending={importBusy}
            disabled={!ready || importBusy}
          >
            Sicherung einspielen
          </Button>
        </div>
      </form>

      <KeyTransfer onReload={reload} />
    </section>
  );
}
