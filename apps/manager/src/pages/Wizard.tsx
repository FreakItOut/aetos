import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  applyFirewall,
  createAdmin,
  exportCa,
  installDocker,
  openDataDir,
  openExternal,
  pairing as loadPairingCommand,
  prepareServer,
  probe as probeCommand,
  startStack,
  stackStatus,
  subscribeEvent,
  writeConfig,
  type EnvProbe,
  type Mode,
  type Pairing,
  type ServiceStatus,
  type SetupProgress,
} from '../lib/ipc';
import {
  MODE_INFO,
  STEP_TITLES,
  buildConfig,
  hasErrors,
  isIpAddress,
  modeUrl,
  validateModeFields,
  type FieldErrors,
  type WizardFieldValues,
} from '../lib/wizard';
import { Alert, Button, Card, Field, ProgressBar, StatusRow, StepHeader, Toggle } from '../components/ui';
import { PairingPanel } from '../components/PairingPanel';
import { LanTrustHint } from '../components/LanTrustHint';
import { TailscalePanel } from '../components/TailscalePanel';
import { NativePanel } from '../components/NativePanel';

const ADMIN_MIN_PASSWORD = 12;

function lampFor(ok: boolean, warn = false) {
  return ok ? ('ok' as const) : warn ? ('warn' as const) : ('bad' as const);
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function defaults(probe: EnvProbe): WizardFieldValues {
  return {
    domain: '',
    acmeEmail: '',
    lanHost: 'nexus.local',
    httpPort: '80',
    httpsPort: '443',
    registrationOpen: true,
    livekitEnabled: true,
    dataDir: probe.server.dir,
    tailscaleHost: '',
    tailscaleIp: '',
    tailscaleUseCert: true,
    nativeNetwork: 'local',
  };
}

export interface WizardProps {
  probe: EnvProbe;
  onDone: () => void;
}

export function Wizard({ probe, onDone }: WizardProps): ReactNode {
  const [step, setStep] = useState(0);
  const [env, setEnv] = useState<EnvProbe>(probe);
  const [refreshing, setRefreshing] = useState(false);
  const [envError, setEnvError] = useState<string | null>(null);

  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<SetupProgress | null>(null);

  const [mode, setMode] = useState<Mode>('local');
  const [values, setValues] = useState<WizardFieldValues>(() => defaults(probe));
  const [errors, setErrors] = useState<FieldErrors>({});

  const [starting, setStarting] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [nativeFirewallActive, setNativeFirewallActive] = useState<boolean | null>(null);
  const [allowNativeNoFirewall, setAllowNativeNoFirewall] = useState(false);
  const [startWarnings, setStartWarnings] = useState<string[]>([]);

  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [adminError, setAdminError] = useState<string | null>(null);
  const [adminBusy, setAdminBusy] = useState(false);

  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [pairingLoading, setPairingLoading] = useState(false);

  useEffect(() => {
    return subscribeEvent('setup:progress', (payload) => {
      const candidate = payload as Partial<SetupProgress> | null;
      if (candidate && typeof candidate.percent === 'number') {
        setProgress({
          step: String(candidate.step ?? 'setup'),
          message: String(candidate.message ?? ''),
          percent: candidate.percent,
        });
      }
    });
  }, []);

  const refreshProbe = useCallback(async (): Promise<EnvProbe | null> => {
    setRefreshing(true);
    setEnvError(null);
    try {
      const next = await probeCommand();
      setEnv(next);
      setValues((current) => (current.dataDir === '' ? { ...current, dataDir: next.server.dir } : current));
      return next;
    } catch (cause) {
      setEnvError(cause instanceof Error ? cause.message : 'Prüfung fehlgeschlagen.');
      return null;
    } finally {
      setRefreshing(false);
    }
  }, []);

  async function runInstallDocker(): Promise<void> {
    setInstalling(true);
    setEnvError(null);
    setProgress({ step: 'docker', message: 'Docker wird installiert …', percent: 5 });
    try {
      await installDocker();
      await refreshProbe();
    } catch (cause) {
      setEnvError(
        `${cause instanceof Error ? cause.message : 'Installation fehlgeschlagen.'} Was tun? Installation als Administrator erneut starten oder Docker manuell installieren und danach „Erneut prüfen“.`,
      );
    } finally {
      setInstalling(false);
    }
  }

  function goNextFromMode(): void {
    setErrors({});
    setStep(2);
  }

  function goNextFromFields(): void {
    const validationMode: Mode = mode === 'native' ? values.nativeNetwork : mode;
    const nextErrors = validateModeFields(validationMode, values);
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;
    setStep(3);
  }

  async function pollUntilRunning(): Promise<ServiceStatus[]> {
    let services: ServiceStatus[] = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      services = await stackStatus();
      if (services.length > 0 && services.every((service) => service.state === 'running')) return services;
      await wait(300);
    }
    return services;
  }

  async function startServer(): Promise<void> {
    setStarting(true);
    setSetupError(null);
    setStartWarnings([]);
    if (mode === 'native' && nativeFirewallActive === false && !allowNativeNoFirewall) {
      setStarting(false);
      setSetupError(
        'Firewall zuerst anwenden (UAC) — oder bewusst „Ohne Firewall starten“ wählen. Was tun? Auf „Firewall-Regeln jetzt anwenden“ klicken und erneut starten.',
      );
      return;
    }
    try {
      await prepareServer();
      await writeConfig(buildConfig(mode, values));
      const warnings = await startStack(mode === 'native' ? { allowWithoutFirewall: allowNativeNoFirewall } : {});
      setStartWarnings(Array.isArray(warnings) ? warnings : []);
      await pollUntilRunning();
      setStep(4);
    } catch (cause) {
      setSetupError(
        `${cause instanceof Error ? cause.message : 'Einrichtung fehlgeschlagen.'} Was tun? Prüfe, ob Docker läuft und die Ports frei sind, und versuche es erneut.`,
      );
    } finally {
      setStarting(false);
    }
  }

  async function submitAdmin(): Promise<void> {
    setAdminError(null);
    if (handle.trim() === '') {
      setAdminError('Bitte einen Administrator-Namen angeben.');
      return;
    }
    if (password.length < ADMIN_MIN_PASSWORD) {
      setAdminError(`Das Passwort muss mindestens ${ADMIN_MIN_PASSWORD} Zeichen haben.`);
      return;
    }
    if (password !== confirmation) {
      setAdminError('Die Passwörter stimmen nicht überein.');
      return;
    }
    setAdminBusy(true);
    try {
      await createAdmin({ handle: handle.trim(), password });
      setStep(5);
    } catch (cause) {
      setAdminError(
        `${cause instanceof Error ? cause.message : 'Administrator konnte nicht angelegt werden.'} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`,
      );
    } finally {
      setAdminBusy(false);
    }
  }

  useEffect(() => {
    if (step !== 5 || pairing !== null || pairingLoading) return;
    setPairingLoading(true);
    setPairingError(null);
    void loadPairingCommand()
      .then((value) => setPairing(value))
      .catch((cause: unknown) => {
        setPairingError(
          `${cause instanceof Error ? cause.message : 'Verbindungsdaten konnten nicht geladen werden.'} Was tun? Server im Dashboard starten und erneut versuchen.`,
        );
      })
      .finally(() => setPairingLoading(false));
  }, [step, pairing, pairingLoading]);

  const dockerMissing = !env.docker.installed || !env.docker.running;

  return (
    <div className="content">
      <p className="eyebrow">Nexus Server Control Center</p>

      {step === 0 ? (
        <>
          <StepHeader
            step={0}
            title={STEP_TITLES[0]}
            subtitle="Wir prüfen kurz, ob dieser PC alles für den Server mitbringt."
          />
          {envError !== null ? <Alert>{envError}</Alert> : null}
          {progress !== null ? (
            <Card title="Fortschritt">
              <p className="muted">{progress.message}</p>
              <ProgressBar percent={progress.percent} />
            </Card>
          ) : null}
          <div className="grid">
            <StatusRow
              label="Windows"
              lamp="ok"
              detail={`${env.windows.version} · ${env.windows.arch}${env.windows.elevated ? ' · Administrator' : ''}`}
            />
            <StatusRow
              label="WSL2"
              lamp={lampFor(env.wsl.installed && env.wsl.virtualizationEnabled === true, env.wsl.installed)}
              detail={
                env.wsl.installed
                  ? `Version ${env.wsl.version ?? 'unbekannt'}${env.wsl.virtualizationEnabled === false ? ' · Virtualisierung im BIOS aktivieren' : ''}`
                  : 'Nicht installiert — Docker Desktop bringt WSL2 mit.'
              }
            />
            <StatusRow
              label="Docker"
              lamp={lampFor(env.docker.installed && env.docker.running, env.docker.installed)}
              detail={
                !env.docker.installed
                  ? 'Nicht installiert'
                  : env.docker.running
                    ? `${env.docker.version ?? 'installiert'}${env.docker.compose ? ` · Compose ${env.docker.compose}` : ''}`
                    : 'Installiert, Dienst läuft aber nicht'
              }
              testId="probe-docker"
            />
            <StatusRow
              label="Ports"
              lamp={lampFor(!(env.ports.http && env.ports.https), true)}
              detail={`HTTP ${env.ports.http ? 'belegt' : 'frei'} · HTTPS ${env.ports.https ? 'belegt' : 'frei'} · LiveKit ${env.ports.livekitTcp ? 'belegt' : 'frei'} · TURN ${env.ports.turnUdp ? 'belegt' : 'frei'}`}
            />
          </div>
          {dockerMissing ? (
            <Card
              title="Docker fehlt"
              description="Docker führt die Server-Dienste aus. Die Installation kann einige Minuten dauern."
            >
              <div className="inline">
                <Button data-testid="install-docker" pending={installing} onClick={() => void runInstallDocker()}>
                  Docker automatisch installieren
                </Button>
                <Button variant="ghost" disabled={refreshing} onClick={() => void refreshProbe()}>
                  Erneut prüfen
                </Button>
              </div>
              <Alert tone="info">
                Hinweis: Nach der Installation kann ein Neustart nötig sein. Ist die Virtualisierung im BIOS
                deaktiviert, muss sie dort aktiviert werden.
              </Alert>
            </Card>
          ) : (
            <Alert tone="success">Alle Voraussetzungen erfüllt.</Alert>
          )}
          <div className="btn-row">
            <Button data-testid="wizard-next" variant="primary" disabled={refreshing || installing} onClick={() => setStep(1)}>
              Weiter
            </Button>
          </div>
        </>
      ) : null}

      {step === 1 ? (
        <>
          <StepHeader
            step={1}
            title={STEP_TITLES[1]}
            subtitle="Wie soll dein Server erreichbar sein? Du kannst das später ändern."
          />
          <div className="mode-grid">
            {(['local', 'lan', 'public', 'tailscale', 'native'] as const).map((candidate) => {
              const info = MODE_INFO[candidate];
              return (
                <button
                  key={candidate}
                  type="button"
                  data-testid={candidate === 'native' ? 'native-mode' : `mode-${candidate}`}
                  className={`mode-card ${mode === candidate ? 'active' : ''}`}
                  onClick={() => setMode(candidate)}
                >
                  <h3>{info.title}</h3>
                  <p className="muted">{info.description}</p>
                  <div className="pro-con">
                    <span>
                      <strong>Vorteil:</strong> {info.pros}
                    </span>
                    <span>
                      <strong>Nachteil:</strong> {info.cons}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setStep(0)}>
              Zurück
            </Button>
            <Button data-testid="wizard-next" variant="primary" onClick={goNextFromMode}>
              Weiter
            </Button>
          </div>
        </>
      ) : null}

      {step === 2 ? (
        <>
          <StepHeader
            step={2}
            title={STEP_TITLES[2]}
            subtitle="Die meisten Werte passen bereits. Ports sind die Türen, über die der Server erreichbar ist."
          />
          <Card title={MODE_INFO[mode].title} description={MODE_INFO[mode].description}>
            {mode === 'public' ? (
              <>
                <div className="grid grid-2">
                  <Field
                    label="Domain"
                    data-testid="field-domain"
                    placeholder="chat.example.com"
                    value={values.domain}
                    error={errors.domain}
                    onChange={(event) => setValues({ ...values, domain: event.target.value })}
                  />
                  <Field
                    label="E-Mail für TLS-Zertifikat"
                    data-testid="field-acme-email"
                    placeholder="admin@example.com"
                    value={values.acmeEmail}
                    error={errors.acmeEmail}
                    onChange={(event) => setValues({ ...values, acmeEmail: event.target.value })}
                  />
                </div>
                <Alert tone="info">
                  Domain zeigt auf diesen Server, Ports 80/443 müssen erreichbar sein. Bei
                  ACME-Fehlern Domain/DNS prüfen.
                </Alert>
              </>
            ) : null}
            {mode === 'lan' ? (
              <>
                <Field
                  label="LAN-Host oder IP"
                  data-testid="field-lan-host"
                  placeholder="nexus.local oder 192.168.1.20"
                  value={values.lanHost}
                  error={errors.lanHost}
                  hint="Andere Geräte erreichen den Server unter diesem Namen."
                  onChange={(event) => setValues({ ...values, lanHost: event.target.value })}
                />
                {isIpAddress(values.lanHost) ? (
                  <Alert tone="warning">
                    Passkeys/WebAuthn benötigen einen Hostnamen; mit einer IP sind sie nicht verfügbar.
                  </Alert>
                ) : null}
                <Alert tone="info">
                  Weicht der HTTPS-Port von 443 ab, erscheint er in der Client-URL (z. B.{' '}
                  <span className="mono">:8443</span>).
                </Alert>
                <LanTrustHint
                  onOpenDataDir={() => openDataDir().catch(() => undefined)}
                  onExportCa={() => exportCa()}
                />
              </>
            ) : null}
            {mode === 'tailscale' ? (
              <>
                <TailscalePanel
                  value={{
                    host: values.tailscaleHost,
                    ip: values.tailscaleIp,
                    useCert: values.tailscaleUseCert,
                  }}
                  hostError={errors.tailscaleHost}
                  onChange={(patch) =>
                    setValues((current) => ({
                      ...current,
                      ...(patch.host !== undefined ? { tailscaleHost: patch.host } : {}),
                      ...(patch.ip !== undefined ? { tailscaleIp: patch.ip } : {}),
                      ...(patch.useCert !== undefined ? { tailscaleUseCert: patch.useCert } : {}),
                    }))
                  }
                />
                {progress !== null ? (
                  <div className="stack">
                    <p className="muted">{progress.message}</p>
                    <ProgressBar percent={progress.percent} />
                  </div>
                ) : null}
              </>
            ) : null}
            {mode === 'native' ? (
              <>
                <div className="grid grid-2" data-testid="native-network">
                  {(
                    [
                      ['local', 'Lokal', '127.0.0.1, HTTP, keine Ports im LAN.'],
                      ['lan', 'LAN', 'HTTPS mit eigener CA, CA-Trust nötig, RTC im LAN.'],
                      ['tailscale', 'Tailscale', 'Nur im Tailnet, wss://, Cert oder eigene CA.'],
                      ['public', 'Öffentlich', 'Domain + ACME, Ports 80/443 nötig.'],
                    ] as const
                  ).map(([network, title, description]) => (
                    <button
                      key={network}
                      type="button"
                      data-testid={`native-network-${network}`}
                      className={`mode-card ${values.nativeNetwork === network ? 'active' : ''}`}
                      onClick={() => setValues({ ...values, nativeNetwork: network })}
                    >
                      <h3>{title}</h3>
                      <p className="muted">{description}</p>
                    </button>
                  ))}
                </div>

                {values.nativeNetwork === 'local' ? (
                  <Alert tone="info">Nur auf diesem PC erreichbar: http://127.0.0.1.</Alert>
                ) : null}

                {values.nativeNetwork === 'lan' ? (
                  <>
                    <Field
                      label="LAN-Host oder IP"
                      data-testid="field-lan-host"
                      value={values.lanHost}
                      error={errors.lanHost}
                      onChange={(event) => setValues({ ...values, lanHost: event.target.value })}
                    />
                    {isIpAddress(values.lanHost) ? (
                      <Alert tone="warning">
                        Passkeys/WebAuthn benötigen einen Hostnamen; mit einer IP sind sie nicht
                        verfügbar.
                      </Alert>
                    ) : null}
                    <Alert tone="info">
                      HTTPS mit eigener CA — Zertifikat auf allen Geräten vertrauen. RTC läuft im LAN
                      über denselben Host.
                    </Alert>
                    <LanTrustHint
                      onOpenDataDir={() => openDataDir().catch(() => undefined)}
                      onExportCa={() => exportCa()}
                    />
                  </>
                ) : null}

                {values.nativeNetwork === 'public' ? (
                  <>
                    <div className="grid grid-2">
                      <Field
                        label="Domain"
                        data-testid="field-domain"
                        placeholder="chat.example.com"
                        value={values.domain}
                        error={errors.domain}
                        onChange={(event) => setValues({ ...values, domain: event.target.value })}
                      />
                      <Field
                        label="E-Mail für TLS-Zertifikat"
                        data-testid="field-acme-email"
                        placeholder="admin@example.com"
                        value={values.acmeEmail}
                        error={errors.acmeEmail}
                        onChange={(event) => setValues({ ...values, acmeEmail: event.target.value })}
                      />
                    </div>
                    <Alert tone="info">
                      DNS muss auf diesen Server zeigen; Ports 80/443 müssen erreichbar sein.
                    </Alert>
                  </>
                ) : null}

                {values.nativeNetwork === 'tailscale' ? (
                  <TailscalePanel
                    value={{
                      host: values.tailscaleHost,
                      ip: values.tailscaleIp,
                      useCert: values.tailscaleUseCert,
                    }}
                    hostError={errors.tailscaleHost}
                    onChange={(patch) =>
                      setValues((current) => ({
                        ...current,
                        ...(patch.host !== undefined ? { tailscaleHost: patch.host } : {}),
                        ...(patch.ip !== undefined ? { tailscaleIp: patch.ip } : {}),
                        ...(patch.useCert !== undefined ? { tailscaleUseCert: patch.useCert } : {}),
                      }))
                    }
                  />
                ) : null}

                <NativePanel
                  allowNoFirewall={allowNativeNoFirewall}
                  onAllowNoFirewallChange={setAllowNativeNoFirewall}
                  onFirewallActiveChange={setNativeFirewallActive}
                />
              </>
            ) : null}
            <div className="grid grid-2">
              <Field
                label="HTTP-Port"
                data-testid="field-http-port"
                value={values.httpPort}
                error={errors.httpPort}
                onChange={(event) => setValues({ ...values, httpPort: event.target.value })}
              />
              <Field
                label="HTTPS-Port"
                data-testid="field-https-port"
                value={values.httpsPort}
                error={errors.httpsPort}
                onChange={(event) => setValues({ ...values, httpsPort: event.target.value })}
              />
            </div>
            <Field
              label="Datenordner"
              value={values.dataDir}
              hint="Hier liegen Datenbank, Medien und Backups."
              onChange={(event) => setValues({ ...values, dataDir: event.target.value })}
            />
            <Toggle
              label="Registrierung offen (neue Konten erlauben)"
              checked={values.registrationOpen}
              onChange={(checked) => setValues({ ...values, registrationOpen: checked })}
            />
            <Toggle
              label="LiveKit für Sprach-/Videoanrufe aktivieren"
              checked={values.livekitEnabled}
              onChange={(checked) => setValues({ ...values, livekitEnabled: checked })}
            />
          </Card>
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setStep(1)}>
              Zurück
            </Button>
            <Button data-testid="wizard-next" variant="primary" onClick={goNextFromFields}>
              Weiter
            </Button>
          </div>
        </>
      ) : null}

      {step === 3 ? (
        <>
          <StepHeader
            step={3}
            title={STEP_TITLES[3]}
            subtitle="Bitte prüfen. Danach werden die Dienste eingerichtet und gestartet."
          />
          <Card title="Deine Konfiguration">
            <dl className="summary">
              <div>
                <dt>Modus</dt>
                <dd>{MODE_INFO[mode].title}</dd>
              </div>
              {mode === 'public' ? (
                <div>
                  <dt>Domain</dt>
                  <dd>{values.domain}</dd>
                </div>
              ) : null}
              {mode === 'lan' ? (
                <div>
                  <dt>LAN-Host</dt>
                  <dd>{values.lanHost}</dd>
                </div>
              ) : null}
              {mode === 'tailscale' ? (
                <div>
                  <dt>Tailscale</dt>
                  <dd>
                    {values.tailscaleHost}
                    {values.tailscaleUseCert ? ' · Zertifikat' : ''}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Adresse</dt>
                <dd>{modeUrl(mode, values)}</dd>
              </div>
              <div>
                <dt>Ports</dt>
                <dd>
                  {values.httpPort} / {values.httpsPort}
                </dd>
              </div>
              <div>
                <dt>Registrierung</dt>
                <dd>{values.registrationOpen ? 'offen' : 'geschlossen'}</dd>
              </div>
              <div>
                <dt>LiveKit</dt>
                <dd>{values.livekitEnabled ? 'aktiv' : 'aus'}</dd>
              </div>
              <div>
                <dt>Datenordner</dt>
                <dd>{values.dataDir}</dd>
              </div>
            </dl>
          </Card>
          {setupError !== null ? <Alert>{setupError}</Alert> : null}
          {mode === 'native' ? (
            <Alert tone="info">
              <div className="stack">
                <p>
                  <strong>Firewall-Regeln anwenden (empfohlen, UAC):</strong> blockiert 17881/TCP per
                  Firewall (UAC); lokale Calls nutzen UDP-Loopback. Der Start ist auch ohne diesen
                  Schritt möglich — dann Haken setzen.
                </p>
                <Toggle
                  testId="native-allow-no-firewall"
                  label="Ohne Firewall starten (nicht empfohlen)"
                  checked={allowNativeNoFirewall}
                  onChange={setAllowNativeNoFirewall}
                />
                <div className="btn-row" style={{ justifyContent: 'flex-start' }}>
                  <Button
                    data-testid="native-firewall-apply"
                    variant="secondary"
                    onClick={() => void applyFirewall().catch(() => undefined)}
                  >
                    Firewall-Regeln jetzt anwenden
                  </Button>
                </div>
              </div>
            </Alert>
          ) : null}
          <div className="btn-row">
            <Button variant="ghost" disabled={starting} onClick={() => setStep(2)}>
              Zurück
            </Button>
            <Button data-testid="wizard-start" variant="primary" pending={starting} onClick={() => void startServer()}>
              {setupError !== null ? 'Erneut versuchen' : 'Server einrichten und starten'}
            </Button>
          </div>
        </>
      ) : null}

      {step === 4 ? (
        <>
          <StepHeader
            step={4}
            title={STEP_TITLES[4]}
            subtitle="Lege den ersten Administrator an. Nur damit kannst du den Server verwalten."
          />
          {startWarnings.length > 0 ? (
            <Alert tone="warning">
              <div className="stack">
                {startWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            </Alert>
          ) : null}
          <Card title="Administrator">
            <Field
              label="Name"
              data-testid="admin-handle"
              value={handle}
              autoComplete="username"
              onChange={(event) => setHandle(event.target.value)}
            />
            <Field
              label="Passwort"
              data-testid="admin-password"
              type="password"
              autoComplete="new-password"
              hint={`Mindestens ${ADMIN_MIN_PASSWORD} Zeichen.`}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Field
              label="Passwort bestätigen"
              data-testid="admin-confirm"
              type="password"
              autoComplete="new-password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
            {adminError !== null ? <Alert>{adminError}</Alert> : null}
            <div className="btn-row">
              <Button data-testid="admin-create" variant="primary" pending={adminBusy} onClick={() => void submitAdmin()}>
                Administrator anlegen
              </Button>
            </div>
          </Card>
        </>
      ) : null}

      {step === 5 ? (
        <>
          <StepHeader step={5} title={STEP_TITLES[5]} subtitle="Fast fertig — so verbindest du deine Geräte." />
          {pairingLoading ? <Alert tone="info">Verbindungsdaten werden geladen …</Alert> : null}
          {pairingError !== null ? <Alert>{pairingError}</Alert> : null}
          {pairing !== null ? <PairingPanel pairing={pairing} onOpenExternal={(url) => openExternal(url)} /> : null}
          <div className="btn-row">
            <Button data-testid="wizard-finish" variant="primary" onClick={onDone}>
              Zum Dashboard
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
