import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  checkRestore,
  createBackup,
  deleteBackup,
  getBackupSchedule,
  listBackups,
  restoreBackup,
  setBackupSchedule,
  stackStatus,
  subscribeEvent,
  type BackupInfo,
  type BackupSchedule,
  type RestorePreflight,
} from '../lib/ipc';
import { formatBytes, formatDate } from '../lib/format';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  ProgressBar,
  Toggle,
} from '../components/ui';
import { Icon } from '../components/icons';
import { confirmAction, usePreferences } from '../lib/preferences';

const RESTORE_WORD = 'WIEDERHERSTELLEN';

interface RestoreDialog {
  backup: BackupInfo;
  word: string;
  preflight: RestorePreflight | null;
  checking: boolean;
  error: string | null;
}

function messageOf(cause: unknown, fallback: string): string {
  return `${cause instanceof Error ? cause.message : fallback} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`;
}

/** Bestätigung: Backup-Name (ID) oder das bisherige Wort. */
export function restoreConfirmationMatches(backup: BackupInfo, word: string): boolean {
  const trimmed = word.trim();
  return trimmed === backup.id || trimmed === RESTORE_WORD;
}

export function BackupsPage(): ReactNode {
  const { preferences } = usePreferences();
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [schedule, setSchedule] = useState<BackupSchedule>({ enabled: false, time: '02:00', keep: 7 });
  const [scheduleSaved, setScheduleSaved] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<{ message: string; percent: number } | null>(null);
  const [restore, setRestore] = useState<RestoreDialog | null>(null);
  const restoreLock = useRef(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [nextBackups, nextSchedule] = await Promise.all([listBackups(), getBackupSchedule()]);
      setBackups(nextBackups);
      setSchedule(nextSchedule);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, 'Sicherungen konnten nicht geladen werden.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return subscribeEvent('backup:progress', (payload) => {
      const value = payload as Partial<{ message: string; percent: number }> | null;
      if (value && typeof value.percent === 'number') {
        setProgress({ message: String(value.message ?? ''), percent: value.percent });
      }
    });
  }, []);

  useEffect(() => {
    return subscribeEvent('restore:progress', (payload) => {
      const value = payload as Partial<{ message: string; percent: number }> | null;
      if (value && typeof value.percent === 'number') {
        setRestoreProgress({ message: String(value.message ?? ''), percent: value.percent });
      }
    });
  }, []);

  async function runCreate(): Promise<void> {
    setBusy('create');
    setError(null);
    setNotice(null);
    try {
      const created = await createBackup();
      setNotice(`Sicherung ${created.id} erstellt (${formatBytes(created.sizeBytes)}).`);
      await load();
    } catch (cause) {
      setError(messageOf(cause, 'Sicherung konnte nicht erstellt werden.'));
    } finally {
      setBusy(null);
    }
  }

  /** Schritt „Prüfen“ – rein lesend (ID-Whitelist, Manifest, Stack-Status). */
  async function runCheck(backup: BackupInfo): Promise<void> {
    setRestore((current) =>
      current === null ? current : { ...current, checking: true, error: null },
    );
    setError(null);
    try {
      const preflight = await checkRestore(backup.id);
      setRestore((current) => (current === null ? current : { ...current, preflight, checking: false }));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Prüfung fehlgeschlagen.';
      setRestore((current) => (current === null ? current : { ...current, checking: false, error: message }));
    }
  }

  /** Schritt „Jetzt einspielen“ – prüft bei Bedarf vorher und startet dann. */
  async function runRestore(backup: BackupInfo, word: string): Promise<void> {
    if (!restoreConfirmationMatches(backup, word) || busy !== null || restoreLock.current) return;
    restoreLock.current = true;
    setBusy(`restore:${backup.id}`);
    setError(null);
    setNotice(null);
    setRestoreProgress({ message: 'Wiederherstellung wird vorbereitet …', percent: 5 });
    let executing = false;
    try {
      if (restore?.preflight === null || restore === null) {
        const preflight = await checkRestore(backup.id);
        setRestore((current) => (current === null ? current : { ...current, preflight }));
      }
      executing = true;
      await restoreBackup(backup.id);
      const services = await stackStatus();
      const healthy = services.length > 0 && services.every((service) => service.health !== 'unhealthy');
      setNotice(
        `Wiederherstellung abgeschlossen. Health: ${healthy ? 'gesund' : 'bitte Dashboard prüfen'}.`,
      );
      setRestore(null);
      await load();
    } catch (cause) {
      const message = messageOf(cause, 'Wiederherstellung fehlgeschlagen.');
      const withNote =
        executing && !message.includes('Pre-Restore-Backup')
          ? `${message} Pre-Restore-Backup vorhanden.`
          : message;
      setError(withNote);
      setRestore((current) => (current === null ? current : { ...current, error: withNote }));
    } finally {
      setBusy(null);
      setRestoreProgress(null);
      restoreLock.current = false;
    }
  }

  async function runDelete(backup: BackupInfo): Promise<void> {
    if (!confirmAction(preferences, `Sicherung ${backup.id} endgültig löschen?`)) return;
    setBusy(`delete:${backup.id}`);
    setError(null);
    try {
      await deleteBackup(backup.id);
      await load();
    } catch (cause) {
      setError(messageOf(cause, 'Sicherung konnte nicht gelöscht werden.'));
    } finally {
      setBusy(null);
    }
  }

  async function saveSchedule(): Promise<void> {
    setBusy('schedule');
    setError(null);
    setScheduleSaved(false);
    try {
      await setBackupSchedule(schedule);
      setScheduleSaved(true);
    } catch (cause) {
      setError(messageOf(cause, 'Zeitplan konnte nicht gespeichert werden.'));
    } finally {
      setBusy(null);
    }
  }

  const confirmationReady = restore !== null && restoreConfirmationMatches(restore.backup, restore.word);

  return (
    <div className="content">
      <PageHeader
        title="Backups"
        description="Sicherungen der Datenbank und Dateien. Wiederherstellen überschreibt den aktuellen Stand."
        actions={
          <Button data-testid="backup-create" variant="primary" pending={busy === 'create'} onClick={() => void runCreate()}>
            Sicherung erstellen
          </Button>
        }
      />

      {error !== null ? <Alert>{error}</Alert> : null}
      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}
      {progress !== null ? (
        <Card title="Sicherung läuft" description={progress.message}>
          <div data-testid="backup-progress">
            <ProgressBar percent={progress.percent} />
          </div>
        </Card>
      ) : null}

      <Card
        title="Vorhandene Sicherungen"
        description={
          backups.length === 0
            ? 'Noch keine Sicherung angelegt.'
            : `${backups.length} ${backups.length === 1 ? 'Sicherung' : 'Sicherungen'}`
        }
      >
        <div className="stack" data-testid="backup-list">
          {backups.length === 0 ? (
            <EmptyState
              icon={<Icon name="backups" />}
              title="Noch keine Sicherungen."
              description="Erstelle die erste Sicherung, um Datenbank und Dateien abzusichern."
            />
          ) : null}
          {backups.map((backup) => (
            <div className="backup-row" key={backup.id} data-testid={`backup-row-${backup.id}`}>
              <div className="service-main">
                <span className="service-name">{formatDate(backup.createdAt)}</span>
                <span className="service-meta">
                  {formatBytes(backup.sizeBytes)} · Version {backup.version} · {backup.id}
                </span>
              </div>
              <span className={`badge ${backup.status === 'ok' ? 'badge-ok' : 'badge-bad'}`}>
                {backup.status === 'ok' ? 'OK' : 'Beschädigt'}
              </span>
              <div className="row-actions">
                <Button
                  data-testid="backup-restore"
                  variant="danger"
                  disabled={busy !== null || backup.status !== 'ok'}
                  onClick={() =>
                    setRestore({ backup, word: '', preflight: null, checking: false, error: null })
                  }
                >
                  Wiederherstellen
                </Button>
                <Button data-testid="backup-delete" variant="ghost" disabled={busy !== null} onClick={() => void runDelete(backup)}>
                  Löschen
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {restore !== null ? (
        <Card
          title="Sicherung wiederherstellen"
          description="Achtung: Datenbank und Dateien werden mit dem Stand der Sicherung überschrieben."
          className="card-danger"
        >
          <Alert tone="warning">
            Dies überschreibt den aktuellen Server-Stand. Zum Bestätigen den Backup-Namen{' '}
            <strong>{restore.backup.id}</strong> eingeben (oder <strong>{RESTORE_WORD}</strong>).
          </Alert>
          <p className="muted">
            Vor dem Einspielen legt die CLI automatisch ein Pre-Restore-Backup des aktuellen Stands
            an. Während des Laufs wird der Stack gestoppt und danach neu gestartet.
          </p>
          <div style={{ maxWidth: 360 }}>
            <Field
              label="Backup-Name zur Bestätigung"
              data-testid="backup-restore-word"
              autoComplete="off"
              value={restore.word}
              onChange={(event) =>
                setRestore({ ...restore, word: event.target.value, error: null })
              }
            />
          </div>

          {restore.error !== null ? (
            <div data-testid="backup-restore-error">
              <Alert>{restore.error}</Alert>
            </div>
          ) : null}

          {restore.preflight !== null ? (
            <div className="stack" data-testid="backup-restore-preflight">
              <Alert tone="success">
                Prüfung erfolgreich: {restore.preflight.files.length}{' '}
                {restore.preflight.files.length === 1 ? 'Datei' : 'Dateien'} verifiziert
                (Manifest + SHA256), Stack: {restore.preflight.stackSummary}.
              </Alert>
              <div className="grid grid-2">
                <p>
                  <span className="muted">Backup: </span>
                  <span className="mono">{restore.preflight.id}</span>
                </p>
                <p>
                  <span className="muted">Erstellt: </span>
                  {formatDate(restore.preflight.createdAt)}
                </p>
                <p>
                  <span className="muted">Größe: </span>
                  {formatBytes(restore.preflight.sizeBytes)}
                </p>
                <p>
                  <span className="muted">Pre-Restore-Backup: </span>
                  {restore.preflight.preRestoreBackup ? 'wird automatisch erstellt' : 'unbekannt'}
                </p>
              </div>
            </div>
          ) : null}

          {restoreProgress !== null ? (
            <Card title="Wiederherstellung läuft" description={restoreProgress.message}>
              <div data-testid="backup-restore-progress">
                <ProgressBar percent={restoreProgress.percent} />
              </div>
            </Card>
          ) : null}

          <div className="btn-row">
            <Button variant="ghost" disabled={busy !== null} onClick={() => setRestore(null)}>
              Abbrechen
            </Button>
            <Button
              data-testid="backup-restore-check"
              variant="secondary"
              disabled={!confirmationReady || busy !== null || restore.checking}
              pending={restore.checking}
              onClick={() => void runCheck(restore.backup)}
            >
              Prüfen
            </Button>
            <Button
              data-testid="backup-restore-confirm"
              variant="danger"
              disabled={!confirmationReady || busy !== null}
              pending={busy === `restore:${restore.backup.id}`}
              onClick={() => void runRestore(restore.backup, restore.word)}
            >
              Jetzt einspielen
            </Button>
          </div>
        </Card>
      ) : null}

      <Card title="Zeitplan" description="Läuft über die Windows-Aufgabenplanung, auch wenn der Händler geschlossen ist.">
        <Toggle
          testId="backup-schedule-enabled"
          label="Automatische Sicherungen"
          checked={schedule.enabled}
          onChange={(enabled) => {
            setSchedule({ ...schedule, enabled });
            setScheduleSaved(false);
          }}
        />
        <div className="grid grid-2" style={{ maxWidth: 520 }}>
          <Field
            label="Uhrzeit"
            type="time"
            data-testid="backup-schedule-time"
            value={schedule.time}
            onChange={(event) => {
              setSchedule({ ...schedule, time: event.target.value });
              setScheduleSaved(false);
            }}
          />
          <Field
            label="Aufbewahrung (Anzahl)"
            type="number"
            min={1}
            data-testid="backup-schedule-keep"
            value={String(schedule.keep)}
            onChange={(event) => {
              setSchedule({ ...schedule, keep: Number(event.target.value) });
              setScheduleSaved(false);
            }}
          />
        </div>
        {scheduleSaved ? <Alert tone="success">Zeitplan gespeichert.</Alert> : null}
        <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
          <Button data-testid="backup-schedule-save" variant="primary" pending={busy === 'schedule'} onClick={() => void saveSchedule()}>
            Zeitplan speichern
          </Button>
        </div>
      </Card>
    </div>
  );
}
