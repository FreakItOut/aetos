import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  applyFirewall,
  nativeAutostartStatus,
  nativeLogs,
  nativePrepare,
  nativeProbe,
  nativeRestart,
  nativeStart,
  nativeStatus,
  nativeStop,
  subscribeEvent,
  type NativeComponent,
  type NativeProbe,
  type NativeStatus,
} from '../lib/ipc';
import { Alert, Button, Card, EmptyState, ProgressBar, StatusRow, Toggle, type Lamp } from './ui';
import { Icon } from './icons';
import { withTimeout } from '../lib/timeout';

const IPC_TIMEOUT_MS = 5000;
const START_TIMEOUT_MS = 180_000;
const STOP_TIMEOUT_MS = 30_000;
const ACTION_TIMEOUT_MS = 60_000;
const TIMEOUT_MESSAGE = 'Server antwortet nicht — erneut versuchen.';

const KNOWN_COMPONENTS = ['Node', 'PostgreSQL', 'SeaweedFS', 'LiveKit', 'Garnet', 'Caddy'];

function lampFor(state: string, health: string): Lamp {
  if (state === 'running' || state === 'healthy') {
    return health === 'unhealthy' ? 'warn' : 'ok';
  }
  if (state === 'starting') return 'warn';
  return 'bad';
}

function messageOf(cause: unknown, fallback: string): string {
  return `${cause instanceof Error ? cause.message : fallback} Was tun? Prüfe Download/Hash und ob der Port 18080 frei ist, dann erneut versuchen.`;
}

export interface NativePanelProps {
  /** Kontrollierte Checkbox „Ohne Firewall starten" (sonst interner State). */
  allowNoFirewall?: boolean | undefined;
  onAllowNoFirewallChange?: ((allowed: boolean) => void) | undefined;
  onFirewallActiveChange?: ((active: boolean | null) => void) | undefined;
  /** Optionaler Wechsel in die Einstellungen (Autostart). */
  onOpenSettings?: (() => void) | undefined;
}

export function NativePanel({
  allowNoFirewall: controlledAllow,
  onAllowNoFirewallChange,
  onFirewallActiveChange,
  onOpenSettings,
}: NativePanelProps = {}): ReactNode {
  const [probe, setProbe] = useState<NativeProbe | null>(null);
  const [status, setStatus] = useState<NativeStatus | null>(null);
  const [components, setComponents] = useState<NativeComponent[]>(
    KNOWN_COMPONENTS.map((name) => ({ name, version: '—', installed: false })),
  );
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);
  const [busy, setBusy] = useState<'prepare' | 'start' | 'stop' | 'restart' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [firewallBusy, setFirewallBusy] = useState(false);
  const [firewallError, setFirewallError] = useState<string | null>(null);
  const [allowNoFirewall, setAllowNoFirewall] = useState(false);
  const [autostart, setAutostart] = useState<{ enabled: boolean; taskName: string } | null>(null);
  const allow = controlledAllow ?? allowNoFirewall;
  const setAllow = onAllowNoFirewallChange ?? setAllowNoFirewall;
  const [logsService, setLogsService] = useState('api');
  const [logs, setLogs] = useState<string[]>([]);
  const [logsError, setLogsError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const [nextProbe, nextStatus] = await Promise.all([
        withTimeout(nativeProbe(), IPC_TIMEOUT_MS, TIMEOUT_MESSAGE),
        withTimeout(nativeStatus(), IPC_TIMEOUT_MS, TIMEOUT_MESSAGE),
      ]);
      setProbe(nextProbe);
      setStatus(nextStatus);
      if (nextProbe.components !== undefined && nextProbe.components.length > 0) {
        setComponents(nextProbe.components);
      }
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : TIMEOUT_MESSAGE);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return subscribeEvent('native:changed', () => void refresh());
  }, [refresh]);

  useEffect(() => {
    void nativeAutostartStatus()
      .then((status) => setAutostart({ enabled: status.enabled, taskName: status.taskName }))
      .catch(() => setAutostart(null));
  }, []);

  useEffect(() => {
    return subscribeEvent('native:progress', (payload) => {
      const value = payload as Partial<{ message: string; percent: number }> | null;
      if (value && typeof value.percent === 'number') {
        setProgress({ message: String(value.message ?? ''), percent: value.percent });
      }
    });
  }, []);

  const loadLogs = useCallback(async (service: string): Promise<void> => {
    try {
      setLogs(await nativeLogs(service, 200));
      setLogsError(null);
    } catch (cause) {
      setLogsError(messageOf(cause, 'Logs konnten nicht geladen werden.'));
    }
  }, []);

  useEffect(() => {
    void loadLogs(logsService);
  }, [logsService, loadLogs]);

  async function prepare(): Promise<void> {
    setBusy('prepare');
    setError(null);
    setProgress({ message: 'Komponenten werden geladen …', percent: 1 });
    try {
      const result = await nativePrepare();
      setComponents(result.components.length > 0 ? result.components : components);
      if (!result.ok) {
        setError('Komponenten unvollständig. Was tun? Download/Hash prüfen und erneut versuchen.');
      }
      await refresh();
    } catch (cause) {
      setError(messageOf(cause, 'Komponenten konnten nicht geladen werden.'));
    } finally {
      setBusy(null);
    }
  }

  async function run(action: 'start' | 'stop' | 'restart'): Promise<void> {
    setBusy(action);
    setError(null);
    try {
      if (action === 'start') {
        const gate = status?.firewallActive ?? probe?.firewallActive ?? null;
        const allowWithoutFirewall = gate === false && allow;
        const result = allowWithoutFirewall
          ? await withTimeout(nativeStart({ allowWithoutFirewall: true }), START_TIMEOUT_MS, TIMEOUT_MESSAGE)
          : await withTimeout(nativeStart(), START_TIMEOUT_MS, TIMEOUT_MESSAGE);
        setWarnings(result?.warnings ?? []);
      } else if (action === 'stop') {
        await withTimeout(nativeStop(), STOP_TIMEOUT_MS, TIMEOUT_MESSAGE);
      } else {
        await withTimeout(
          nativeRestart({
            allowWithoutFirewall: (status?.firewallActive ?? probe?.firewallActive) === false && allow,
          }),
          START_TIMEOUT_MS,
          TIMEOUT_MESSAGE,
        );
      }
      await refresh();
    } catch (cause) {
      setError(messageOf(cause, action === 'stop' ? 'Stoppen fehlgeschlagen.' : 'Start fehlgeschlagen.'));
    } finally {
      setBusy(null);
    }
  }

  async function enableFirewall(): Promise<void> {
    setFirewallBusy(true);
    setFirewallError(null);
    try {
      await withTimeout(applyFirewall(), ACTION_TIMEOUT_MS, TIMEOUT_MESSAGE);
      await refresh();
    } catch (cause) {
      setFirewallError(
        `${cause instanceof Error ? cause.message : 'Firewall-Regeln konnten nicht angewendet werden.'} Was tun? Bestätige die UAC-Abfrage von Windows und versuche es erneut.`,
      );
    } finally {
      setFirewallBusy(false);
    }
  }

  const running = status?.running === true;
  const firewallActive = status?.firewallActive ?? probe?.firewallActive ?? null;
  const firewallBlocked = firewallActive === false && !allow;

  useEffect(() => {
    onFirewallActiveChange?.(firewallActive);
  }, [firewallActive, onFirewallActiveChange]);

  return (
    <div className="stack" data-testid="native-panel">
      {error !== null ? (
        <Alert>
          <div className="stack">
            <p>{error}</p>
            <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
              <Button data-testid="native-retry" variant="secondary" pending={busy !== null} onClick={() => void refresh()}>
                Erneut versuchen
              </Button>
            </div>
          </div>
        </Alert>
      ) : null}
      {probe !== null && !probe.supported ? (
        <Alert tone="warning">
          Native-Modus wird auf diesem System nicht unterstützt (Windows erforderlich).
        </Alert>
      ) : null}
      {warnings.length > 0 ? (
        <Alert tone="warning">
          <div className="stack">
            {warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </Alert>
      ) : null}
      {firewallActive === false ? (
        <Alert tone="error">
          <div className="stack">
            <p>
              <strong>RTC-Port 17881 ist im LAN erreichbar.</strong> Firewall-Regeln jetzt anwenden
              (UAC).
            </p>
            <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
              <Button
                data-testid="native-firewall-apply"
                variant="danger"
                pending={firewallBusy}
                onClick={() => void enableFirewall()}
              >
                Firewall-Regeln jetzt anwenden
              </Button>
            </div>
          </div>
        </Alert>
      ) : null}
      {firewallActive === true ? (
        <Alert tone="success">Firewall aktiv (nur Loopback).</Alert>
      ) : null}
      {firewallError !== null ? <Alert>{firewallError}</Alert> : null}
      <Alert tone="info">
        Native-Dienste sind nur unter <span className="mono">127.0.0.1</span> erreichbar, HTTP-Port{' '}
        <span className="mono">18080</span>. Keine Dienste-/Autostart-Verwaltung in dieser Version.
        Passkeys sind hier nicht verfügbar (RP-ID); Passwort/TOTP nutzen.
      </Alert>

      <Card title="Komponenten" description="Binaries werden bei Bedarf geladen (~500 MB).">
        <div className="stack" data-testid="native-components">
          {components.map((component) => (
            <div className="list-row" key={component.name} data-testid={`native-component-${component.name}`}>
              <span className={`lamp ${component.installed ? 'lamp-ok' : 'lamp-idle'}`} aria-hidden="true" />
              <span>{component.name}</span>
              <span className="service-meta" style={{ marginLeft: 'auto' }}>
                {component.installed ? component.version : ''}
              </span>
              <span className={`badge ${component.installed ? 'badge-ok' : 'badge-idle'}`}>
                {component.installed ? 'bereit' : 'nicht geladen'}
              </span>
            </div>
          ))}
        </div>
        <div className="btn-row">
          <Button
            data-testid="native-prepare"
            variant="secondary"
            pending={busy === 'prepare'}
            disabled={busy !== null}
            onClick={() => void prepare()}
          >
            {error !== null ? 'Erneut versuchen' : 'Komponenten laden'}
          </Button>
        </div>
        {progress !== null ? (
          <div className="stack" data-testid="native-progress">
            <p className="muted">{progress.message}</p>
            <ProgressBar percent={progress.percent} />
          </div>
        ) : null}
      </Card>

      <Card title="Prozesse" description="Start/Stop wirkt auf alle nativen Dienste.">
        {autostart !== null ? (
          <div className="inline" data-testid="native-autostart-status">
            <span className={`lamp ${autostart.enabled ? 'lamp-ok' : 'lamp-idle'}`} aria-hidden="true" />
            <span>
              Autostart: {autostart.enabled ? `Aktiv (Task: ${autostart.taskName})` : 'Inaktiv'}
            </span>
            {onOpenSettings !== undefined ? (
              <Button variant="ghost" onClick={onOpenSettings}>
                Einstellungen
              </Button>
            ) : null}
          </div>
        ) : null}
        {firewallActive === false ? (
          <Toggle
            testId="native-allow-no-firewall"
            label="Ohne Firewall starten (nicht empfohlen)"
            checked={allow}
            onChange={setAllow}
          />
        ) : null}
        <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
          <Button
            data-testid="native-start"
            variant="primary"
            pending={busy === 'start'}
            disabled={busy !== null || firewallBlocked}
            onClick={() => void run('start')}
          >
            Server starten
          </Button>
          {running ? (
            <>
              <Button data-testid="native-stop" variant="secondary" pending={busy === 'stop'} disabled={busy !== null} onClick={() => void run('stop')}>
                {busy === 'stop' ? 'Stoppt …' : 'Stoppen'}
              </Button>
              <Button data-testid="native-restart" variant="secondary" pending={busy === 'restart'} disabled={busy !== null} onClick={() => void run('restart')}>
                Neu starten
              </Button>
            </>
          ) : null}
        </div>
        <div className="stack" data-testid="native-status" data-running={running}>
          {status === null ? <p className="muted">Status wird geladen …</p> : null}
          {status !== null && status.services.length === 0 ? (
            <EmptyState
              icon={<Icon name="server" />}
              title="Keine Prozesse"
              description="Komponenten laden und Server starten."
            />
          ) : null}
          {status?.services.map((service) => (
            <StatusRow
              key={service.name}
              label={service.name}
              lamp={lampFor(service.state, service.health)}
              detail={`${service.state}${service.health !== 'none' ? ` · ${service.health}` : ''}${service.pid !== null ? ` · PID ${service.pid}` : ''}`}
            />
          ))}
        </div>
      </Card>

      <Card title="Logs">
        <div className="inline">
          <label className="field" style={{ minWidth: 220 }}>
            <span className="field-label">Dienst</span>
            <select className="input" value={logsService} onChange={(event) => setLogsService(event.target.value)}>
              <option value="api">API-Server</option>
              <option value="postgres">PostgreSQL</option>
              <option value="livekit">LiveKit</option>
              <option value="web">Web</option>
            </select>
          </label>
          <Button variant="ghost" onClick={() => void loadLogs(logsService)}>
            Aktualisieren
          </Button>
        </div>
        {logsError !== null ? <Alert>{logsError}</Alert> : null}
        <div className="log-frame">
          <div className="log-frame-bar">
            <span className="log-dot" />
            <span className="log-dot" />
            <span className="log-dot" />
            <span className="log-frame-title">{logsService}</span>
            <span className="log-frame-meta">200 Zeilen</span>
          </div>
          <pre className="log-view" data-testid="native-logs">
            {logs.length === 0 ? 'Keine Log-Zeilen.' : logs.join('\n')}
          </pre>
        </div>
      </Card>
    </div>
  );
}
