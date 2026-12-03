import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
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
import { PairingPanel } from '../components/PairingPanel';
import { NativePanel } from '../components/NativePanel';
import { SystemHealthPanel } from '../components/SystemHealthPanel';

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
  const [services, setServices] = useState<ServiceStatus[]>([]);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'start' | 'stop' | 'restart' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [logService, setLogService] = useState<string>(LOG_SERVICES[0].id);
  const [logs, setLogs] = useState('');
  const [logsError, setLogsError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [logTick, setLogTick] = useState(0);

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
    const timer = setInterval(() => void refreshStatus(), 5000);
    return () => {
      mounted.current = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, [refreshStatus]);

  useEffect(() => {
    let cancelled = false;
    void readLogs(logService, 200)
      .then((text) => {
        if (!cancelled) {
          setLogs(text);
          setLogsError(null);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) setLogsError(cause instanceof Error ? cause.message : 'Logs konnten nicht geladen werden.');
      });
    return () => {
      cancelled = true;
    };
  }, [logService, logTick]);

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

      <SystemHealthPanel />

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
                icon="▦"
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

          <Card title="Logs" description="Die letzten 200 Zeilen des gewählten Dienstes.">
            <div className="inline">
              <label className="field" style={{ flex: '1 1 210px', maxWidth: 320 }}>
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
              <Toggle
                testId="logs-refresh"
                label="Automatisch aktualisieren"
                checked={autoRefresh}
                onChange={setAutoRefresh}
              />
              <Button variant="secondary" onClick={() => setLogTick((tick) => tick + 1)}>
                Aktualisieren
              </Button>
            </div>
            {logsError !== null ? <Alert>{logsError}</Alert> : null}
            <div className="log-frame">
              <div className="log-frame-bar">
                <span className="log-dot" />
                <span className="log-dot" />
                <span className="log-dot" />
                <span className="log-frame-title">{logLabel}</span>
                <span className="log-frame-meta">200 Zeilen</span>
              </div>
              <pre className="log-view" data-testid="logs-view">
                {logs === '' ? 'Keine Log-Zeilen.' : logs}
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
