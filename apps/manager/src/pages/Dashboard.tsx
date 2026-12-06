import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  nativeProbe,
  openExternal,
  pairing as loadPairingCommand,
  readLogs,
  restartStack,
  stackStatus,
  startStack,
  stopStack,
  subscribeEvent,
  type Mode,
  type Pairing,
  type ServiceStatus,
} from '../lib/ipc';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  LampDot,
  PageHeader,
  Toggle,
  type Lamp,
} from '../components/ui';
import { Icon } from '../components/icons';
import { PairingPanel } from '../components/PairingPanel';
import { NativePanel } from '../components/NativePanel';
import { SystemHealthPanel } from '../components/SystemHealthPanel';
import { MaintenancePanel } from '../components/MaintenancePanel';
import { SelfTestPanel } from '../components/SelfTestPanel';
import { ConfigPanel } from '../components/ConfigPanel';
import {
  LOG_LIMITS,
  filterLogLines,
  logLevelCounts,
  splitLogText,
  type LogFilterLevel,
} from '../lib/logs';
import { usePreferences } from '../lib/preferences';

const LOG_SERVICES = [
  { id: 'api', label: 'API-Server' },
  { id: 'postgres', label: 'Datenbank' },
  { id: 'livekit', label: 'Sprachserver (LiveKit)' },
  { id: 'caddy', label: 'Webserver (Caddy)' },
] as const;

function lampOf(status: ServiceStatus): Lamp {
  if (status.state === 'running' && status.health !== 'unhealthy') return 'ok';
  if (status.state === 'starting' || status.health === 'starting') return 'warn';
  if (status.state === 'running') return 'warn';
  return 'bad';
}

function badgeOf(lamp: Lamp): string {
  return lamp === 'ok' ? 'badge-ok' : lamp === 'warn' ? 'badge-warn' : lamp === 'bad' ? 'badge-bad' : 'badge-idle';
}

function stateLabel(status: ServiceStatus): string {
  if (status.state === 'running') {
    return status.health === 'healthy' ? 'Läuft · gesund' : status.health === 'starting' ? 'Läuft · startet' : 'Läuft';
  }
  if (status.state === 'starting') return 'Startet …';
  if (status.state === 'exited') return 'Gestoppt';
  return 'Unbekannt';
}

export function Dashboard({
  mode,
  onOpenSettings,
}: {
  mode?: Mode | null | undefined;
  onOpenSettings?: (() => void) | undefined;
} = {}): ReactNode {
  const { preferences } = usePreferences();
  const [services, setServices] = useState<ServiceStatus[]>([]);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'start' | 'stop' | 'restart' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [logService, setLogService] = useState<string>(LOG_SERVICES[0].id);
  const [logs, setLogs] = useState('');
  const [logsError, setLogsError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [logTick, setLogTick] = useState(0);
  const [logLimit, setLogLimit] = useState<number>(preferences.defaultLogLines);
  const [logQuery, setLogQuery] = useState('');
  const [logLevel, setLogLevel] = useState<LogFilterLevel>('all');
  const [logErrorsOnly, setLogErrorsOnly] = useState(false);
  const [logBusy, setLogBusy] = useState(false);
  const [logNotice, setLogNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );

  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [showPairing, setShowPairing] = useState(false);
  const [nativeRunning, setNativeRunning] = useState(false);

  const mounted = useRef(true);

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await stackStatus();
      if (!mounted.current) return;
      setServices(next);
      setStatusError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setStatusError(cause instanceof Error ? cause.message : 'Status konnte nicht gelesen werden.');
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void nativeProbe()
      .then((probe) => {
        if (mounted.current) setNativeRunning(probe.running);
      })
      .catch(() => undefined);
    void refreshStatus();
    const unsubscribe = subscribeEvent('stack:changed', () => void refreshStatus());
    return () => {
      mounted.current = false;
      unsubscribe();
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (preferences.autoRefreshSeconds <= 0) return;
    const timer = setInterval(
      () => void refreshStatus(),
      preferences.autoRefreshSeconds * 1000,
    );
    return () => clearInterval(timer);
  }, [preferences.autoRefreshSeconds, refreshStatus]);

  useEffect(() => {
    setLogLimit(preferences.defaultLogLines);
  }, [preferences.defaultLogLines]);

  useEffect(() => {
    let cancelled = false;
    setLogBusy(true);
    void readLogs(logService, logLimit)
      .then((text) => {
        if (!cancelled) {
          setLogs(text);
          setLogsError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setLogsError(cause instanceof Error ? cause.message : 'Logs konnten nicht geladen werden.');
      })
      .finally(() => {
        if (!cancelled) setLogBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [logService, logLimit, logTick]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = setInterval(() => setLogTick((tick) => tick + 1), 3000);
    return () => clearInterval(timer);
  }, [autoRefresh]);

  async function runAction(action: 'start' | 'stop' | 'restart'): Promise<void> {
    setBusy(action);
    setActionError(null);
    try {
      if (action === 'start') await startStack();
      else if (action === 'stop') await stopStack();
      else await restartStack();
      await refreshStatus();
    } catch (cause) {
      setActionError(
        `${cause instanceof Error ? cause.message : 'Aktion fehlgeschlagen.'} Was tun? Prüfe, ob Docker läuft, und versuche es erneut.`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function showPairingPanel(): Promise<void> {
    setShowPairing(true);
    if (pairing !== null) return;
    setPairingError(null);
    try {
      setPairing(await loadPairingCommand());
    } catch (cause) {
      setPairingError(
        `${cause instanceof Error ? cause.message : 'Verbindungsdaten konnten nicht geladen werden.'} Was tun? Server starten und erneut versuchen.`,
      );
    }
  }

  const native = mode === 'native' || (mode === undefined && nativeRunning);
  const logLabel = LOG_SERVICES.find((service) => service.id === logService)?.label ?? logService;

  const logLines = useMemo(() => splitLogText(logs), [logs]);
  const filteredLines = useMemo(
    () =>
      filterLogLines(logLines, {
        query: logQuery,
        level: logLevel,
        errorsOnly: logErrorsOnly,
      }),
    [logLines, logQuery, logLevel, logErrorsOnly],
  );
  const filteredText = filteredLines.join('\n');
  const logCounts = useMemo(() => logLevelCounts(logLines), [logLines]);

  async function copyLogs(): Promise<void> {
    setLogNotice(null);
    if (filteredText === '') return;
    try {
      const clipboard =
        typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
      if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
        await clipboard.writeText(filteredText);
      } else {
        const area = document.createElement('textarea');
        area.value = filteredText;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const copied =
          typeof document.execCommand === 'function' && document.execCommand('copy');
        area.remove();
        if (!copied) throw new Error('Zwischenablage ist nicht verfügbar.');
      }
      setLogNotice({ tone: 'success', message: 'Logs kopiert.' });
    } catch (cause) {
      setLogNotice({
        tone: 'error',
        message: `${cause instanceof Error ? cause.message : 'Kopieren fehlgeschlagen.'} Was tun? Text manuell markieren und kopieren.`,
      });
    }
  }

  function exportLogs(): void {
    setLogNotice(null);
    if (filteredText === '') return;
    try {
      const blob = new Blob([filteredText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `aetos-${logService}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setLogNotice({ tone: 'success', message: 'Logs exportiert.' });
    } catch (cause) {
      setLogNotice({
        tone: 'error',
        message: `${cause instanceof Error ? cause.message : 'Export fehlgeschlagen.'} Was tun? Logs markieren und manuell speichern.`,
      });
    }
  }

  return (
    <div className="content">
      <PageHeader
        title="Dashboard"
        description="Status der Server-Dienste und schnelle Aktionen."
        actions={
          <Button variant="secondary" onClick={() => void showPairingPanel()}>
            Mit Client verbinden
          </Button>
        }
      />

      {statusError !== null ? <Alert>{statusError}</Alert> : null}
      {actionError !== null ? <Alert>{actionError}</Alert> : null}

      <SelfTestPanel onRestartStack={() => void runAction('restart')} />

      <SystemHealthPanel />

      <MaintenancePanel />

      <ConfigPanel />

      {native ? (
        <NativePanel onOpenSettings={onOpenSettings} />
      ) : (
        <>
          <Card
            title="Dienste"
            description="Alle Dienste laufen in Docker. Start/Stop wirkt auf den gesamten Server."
            actions={
              <>
                <Button
                  data-testid="dash-start"
                  variant="primary"
                  pending={busy === 'start'}
                  disabled={busy !== null}
                  onClick={() => void runAction('start')}
                >
                  Starten
                </Button>
                <Button
                  data-testid="dash-stop"
                  variant="secondary"
                  pending={busy === 'stop'}
                  disabled={busy !== null}
                  onClick={() => void runAction('stop')}
                >
                  Stoppen
                </Button>
                <Button
                  data-testid="dash-restart"
                  variant="secondary"
                  pending={busy === 'restart'}
                  disabled={busy !== null}
                  onClick={() => void runAction('restart')}
                >
                  Neu starten
                </Button>
              </>
            }
          >
            {services.length === 0 ? (
              <EmptyState
                icon={<Icon name="server" />}
                title="Noch kein Status"
                description="Server starten, um Dienste zu sehen."
              />
            ) : (
              <div className="service-grid" data-testid="dash-services">
                {services.map((service) => {
                  const lamp = lampOf(service);
                  return (
                    <div className="service-card" key={service.name} data-testid={`service-${service.name}`}>
                      <LampDot lamp={lamp} />
                      <div className="service-main">
                        <span className="service-name">{service.name}</span>
                        <span className="service-meta">Docker-Dienst</span>
                      </div>
                      <span className={`badge ${badgeOf(lamp)}`}>{stateLabel(service)}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </Card>

          <Card
            title="Logs"
            description={`Die letzten ${logLimit} Zeilen des gewählten Dienstes.`}
          >
            <div className="log-toolbar">
              <label className="field log-field-service">
                <span className="field-label">Dienst</span>
                <select
                  className="input"
                  data-testid="logs-service"
                  value={logService}
                  onChange={(event) => setLogService(event.target.value)}
                >
                  {LOG_SERVICES.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field log-field-search">
                <span className="field-label">Suchen</span>
                <input
                  className="input"
                  type="search"
                  data-testid="logs-search"
                  placeholder="Text in den Logs …"
                  value={logQuery}
                  onChange={(event) => setLogQuery(event.target.value)}
                />
              </label>
              <label className="field log-field-level">
                <span className="field-label">Level</span>
                <select
                  className="input"
                  data-testid="logs-level"
                  value={logLevel}
                  onChange={(event) => setLogLevel(event.target.value as LogFilterLevel)}
                >
                  <option value="all">Alle Level</option>
                  <option value="error">Fehler</option>
                  <option value="warn">Warnungen</option>
                  <option value="info">Infos</option>
                </select>
              </label>
              <label className="field log-field-lines">
                <span className="field-label">Zeilen</span>
                <select
                  className="input"
                  data-testid="logs-lines"
                  value={logLimit}
                  onChange={(event) => setLogLimit(Number(event.target.value))}
                >
                  {LOG_LIMITS.map((limit) => (
                    <option key={limit} value={limit}>
                      {limit === preferences.defaultLogLines ? `${limit} (Standard)` : String(limit)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="log-toolbar-actions">
              <Toggle
                testId="logs-refresh"
                label="Automatisch aktualisieren"
                checked={autoRefresh}
                onChange={setAutoRefresh}
              />
              <Toggle
                testId="logs-errors-only"
                label="Nur letzte Fehler"
                checked={logErrorsOnly}
                onChange={setLogErrorsOnly}
              />
              <Button
                data-testid="logs-refresh-now"
                variant="secondary"
                pending={logBusy}
                onClick={() => setLogTick((tick) => tick + 1)}
              >
                Aktualisieren
              </Button>
              <Button
                data-testid="logs-copy"
                variant="ghost"
                disabled={filteredText === ''}
                onClick={() => void copyLogs()}
              >
                Kopieren
              </Button>
              <Button
                data-testid="logs-export"
                variant="ghost"
                disabled={filteredText === ''}
                onClick={exportLogs}
              >
                Exportieren
              </Button>
            </div>

            {logsError !== null ? <Alert>{logsError}</Alert> : null}
            {logNotice !== null ? (
              <p
                className={`log-notice ${logNotice.tone === 'error' ? 'log-notice-error' : 'log-notice-success'}`}
                data-testid="logs-status"
                role={logNotice.tone === 'error' ? 'alert' : 'status'}
              >
                {logNotice.message}
              </p>
            ) : null}

            <div className="log-frame">
              <div className="log-frame-bar">
                <span className="log-dot" />
                <span className="log-dot" />
                <span className="log-dot" />
                <span className="log-frame-title">{logLabel}</span>
                <span className="log-frame-meta">
                  {filteredLines.length} / {logLines.length} Zeilen · {logCounts.error} Fehler ·{' '}
                  {logCounts.warn} Warnungen
                </span>
              </div>
              <pre className="log-view" data-testid="logs-view">
                {filteredText === ''
                  ? logs === ''
                    ? 'Keine Log-Zeilen.'
                    : 'Keine Zeilen für den aktuellen Filter.'
                  : filteredText}
              </pre>
            </div>
          </Card>
        </>
      )}

      {showPairing ? (
        <Card title="Mit Client verbinden" description="Server-Adresse, Deep-Link und QR-Code zum Koppeln.">
          {pairingError !== null ? <Alert>{pairingError}</Alert> : null}
          {pairing !== null ? <PairingPanel pairing={pairing} onOpenExternal={(url) => openExternal(url)} /> : null}
        </Card>
      ) : null}
    </div>
  );
}
