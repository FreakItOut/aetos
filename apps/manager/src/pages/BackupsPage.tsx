import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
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

function messageOf(cause: unknown, fallback: string): string {
  return `${cause instanceof Error ? cause.message : fallback} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`;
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
  const [restore, setRestore] = useState<{ backup: BackupInfo; word: string } | null>(null);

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

  async function runRestore(backup: BackupInfo, word: string): Promise<void> {
    if (word !== RESTORE_WORD) return;
    setBusy(`restore:${backup.id}`);
    setError(null);
    setNotice(null);
    try {
      await restoreBackup(backup.id);
      const services = await stackStatus();
      const healthy = services.length > 0 && services.every((service) => service.health !== 'unhealthy');
      setNotice(
        `Wiederherstellung abgeschlossen. Health: ${healthy ? 'gesund' : 'bitte Dashboard prüfen'}.`,
      );
      setRestore(null);
      await load();
    } catch (cause) {
      setError(messageOf(cause, 'Wiederherstellung fehlgeschlagen.'));
    } finally {
      setBusy(null);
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
                  disabled={busy !== null}
                  onClick={() => setRestore({ backup, word: '' })}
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
            Dies überschreibt den aktuellen Server-Stand. Zum Bestätigen <strong>{RESTORE_WORD}</strong> eingeben.
          </Alert>
          <div style={{ maxWidth: 320 }}>
            <Field
              label="Bestätigungswort"
              data-testid="backup-restore-word"
              autoComplete="off"
              value={restore.word}
              onChange={(event) => setRestore({ ...restore, word: event.target.value })}
            />
          </div>
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setRestore(null)}>
              Abbrechen
            </Button>
            <Button
              data-testid="backup-restore-confirm"
              variant="danger"
              disabled={restore.word !== RESTORE_WORD || busy !== null}
              pending={busy === `restore:${restore.backup.id}`}
              onClick={() => void runRestore(restore.backup, restore.word)}
            >
              Endgültig wiederherstellen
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
