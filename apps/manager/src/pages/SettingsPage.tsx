import { useEffect, useState, type ReactNode } from 'react';
import {
  applyFirewall,
  exportCa,
  firewallStatus,
  getSettings,
  nativeAutostartStatus,
  openDataDir,
  openDocs,
  openRecoveryFolder,
  recoveryKit,
  removeFirewall,
  restartStack,
  setNativeAutostart,
  setRegistration,
  stopStack,
  subscribeEvent,
  writeConfig,
  type EnvProbe,
  type FirewallStatus,
  type Mode,
  type NativeAutostartStatus,
} from '../lib/ipc';
import { MODE_INFO, buildConfig, hasErrors, validateModeFields, type FieldErrors, type WizardFieldValues } from '../lib/wizard';
import { Alert, Button, Card, Field, PageHeader, Toggle } from '../components/ui';
import { PreferencesPanel } from '../components/PreferencesPanel';
import { LanTrustHint } from '../components/LanTrustHint';
import { TailscalePanel } from '../components/TailscalePanel';
import { AppUpdateCard } from '../components/AppUpdateCard';
import { ServiceCard } from '../components/ServiceCard';
import { confirmAction, usePreferences } from '../lib/preferences';
import { API_VERSION, APP_VERSION, SERVER_VERSION } from '../lib/version';

export function SettingsPage({ probe }: { probe: EnvProbe }): ReactNode {
  const { preferences } = usePreferences();
  const [mode, setMode] = useState<Mode>('local');
  const [values, setValues] = useState<WizardFieldValues>({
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
  });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'stop' | null>(null);
  const [modeChanged, setModeChanged] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState<boolean | null>(null);
  const [registrationBusy, setRegistrationBusy] = useState(false);
  const [registrationUnavailable, setRegistrationUnavailable] = useState(false);
  const [firewall, setFirewall] = useState<FirewallStatus | null>(null);
  const [firewallBusy, setFirewallBusy] = useState<'apply' | 'remove' | null>(null);
  const [firewallError, setFirewallError] = useState<string | null>(null);
  const [firewallConfirm, setFirewallConfirm] = useState(false);
  const [autostart, setAutostart] = useState<NativeAutostartStatus | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [autostartError, setAutostartError] = useState<string | null>(null);

  useEffect(() => {
    void getSettings()
      .then((settings) => setRegistrationOpen(settings.registrationOpen))
      .catch(() => setRegistrationUnavailable(true));
    void firewallStatus()
      .then(setFirewall)
      .catch((cause: unknown) =>
        setFirewallError(cause instanceof Error ? cause.message : 'Firewall-Status konnte nicht geladen werden.'),
      );
    void nativeAutostartStatus()
      .then(setAutostart)
      .catch(() => setAutostart(null));
    return subscribeEvent('firewall:progress', () => undefined);
  }, []);

  async function changeAutostart(enabled: boolean): Promise<void> {
    setAutostartBusy(true);
    setAutostartError(null);
    try {
      const result = await setNativeAutostart(enabled);
      setAutostart((current) =>
        current === null ? current : { ...current, enabled: result.enabled },
      );
    } catch (cause) {
      setAutostartError(
        `${cause instanceof Error ? cause.message : 'Autostart konnte nicht geändert werden.'} Was tun? Task über den Manager neu setzen (nach App-Umzug).`,
      );
    } finally {
      setAutostartBusy(false);
    }
  }

  async function changeRegistration(open: boolean): Promise<void> {
    setRegistrationBusy(true);
    setError(null);
    try {
      const result = await setRegistration(open);
      setRegistrationOpen(result.registrationOpen);
    } catch {
      setRegistrationUnavailable(true);
    } finally {
      setRegistrationBusy(false);
    }
  }

  async function runFirewall(action: 'apply' | 'remove'): Promise<void> {
    setFirewallConfirm(false);
    if (action === 'remove' && !confirmAction(preferences, 'Firewall-Regeln wirklich entfernen?')) return;
    setFirewallBusy(action);
    setFirewallError(null);
    try {
      if (action === 'apply') await applyFirewall();
      else await removeFirewall();
      setFirewall(await firewallStatus());
    } catch (cause) {
      setFirewallError(
        `${cause instanceof Error ? cause.message : 'Firewall-Aktion fehlgeschlagen.'} Was tun? Bestätige die UAC-Abfrage von Windows und versuche es erneut.`,
      );
    } finally {
      setFirewallBusy(null);
    }
  }

  function selectMode(next: Mode): void {
    setModeChanged(next !== mode);
    setMode(next);
  }

  async function save(): Promise<void> {
    const nextErrors = validateModeFields(mode, values);
    setErrors(nextErrors);
    if (hasErrors(nextErrors)) return;
    setBusy('save');
    setError(null);
    setNotice(null);
    try {
      await writeConfig(buildConfig(mode, values));
      await restartStack();
      setNotice('Gespeichert — der Server startet neu.');
      setModeChanged(false);
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Speichern fehlgeschlagen.'} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`,
      );
    } finally {
      setBusy(null);
    }
  }

  async function stop(): Promise<void> {
    if (!confirmAction(preferences, 'Server wirklich stoppen? Laufende Verbindungen werden getrennt.')) {
      return;
    }
    setBusy('stop');
    setError(null);
    setNotice(null);
    try {
      await stopStack();
      setNotice('Server gestoppt.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Server konnte nicht gestoppt werden.');
    } finally {
      setBusy(null);
    }
  }

  async function openDataDirFolder(): Promise<void> {
    try {
      await openDataDir();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Ordner konnte nicht geöffnet werden.');
    }
  }

  async function createRecoveryKit(): Promise<void> {
    setError(null);
    setNotice(null);
    try {
      const kit = await recoveryKit();
      setNotice(`Wiederherstellungs-Kit erstellt: ${kit.path}`);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : 'Wiederherstellungs-Kit konnte nicht erstellt werden.',
      );
    }
  }

  async function openRecoveryKitFolder(): Promise<void> {
    try {
      await openRecoveryFolder();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Kit-Ordner konnte nicht geöffnet werden.');
    }
  }

  return (
    <div className="content">
      <PageHeader
        title="Einstellungen"
        description="Server-Konfiguration und lokale Darstellung. Server-Änderungen brauchen einen Neustart."
        actions={
          <Button variant="secondary" pending={busy === 'stop'} disabled={busy !== null} onClick={() => void stop()}>
            Server stoppen
          </Button>
        }
      />

      {notice !== null ? <Alert tone="success">{notice}</Alert> : null}
      {error !== null ? <Alert>{error}</Alert> : null}

      <PreferencesPanel />

      <Card title="Betriebsmodus" description="Bestimmt, wie der Server erreichbar ist.">
        <div className="mode-grid">
          {(['local', 'lan', 'public', 'tailscale', 'native'] as const).map((candidate) => (
            <button
              key={candidate}
              type="button"
              data-testid={candidate === 'native' ? 'native-mode' : undefined}
              className={`mode-card ${mode === candidate ? 'active' : ''}`}
              onClick={() => selectMode(candidate)}
            >
              <h3>{MODE_INFO[candidate].title}</h3>
              <p className="muted">{MODE_INFO[candidate].description}</p>
            </button>
          ))}
        </div>
        {modeChanged ? (
          <Alert tone="warning">Moduswechsel: Nach dem Speichern ist ein Neustart nötig.</Alert>
        ) : null}
        {mode === 'native' ? (
          <Alert tone="warning">
            Native-Modus: Der Docker-Stack wird nicht verwendet. Dienste laufen direkt als Prozesse
            (experimentell). Passkeys sind hier nicht verfügbar (RP-ID); Passwort/TOTP nutzen.
          </Alert>
        ) : null}
      </Card>

      <Card title="Server-Details" description="Adresse, Ports und Speicherort des Servers.">
        {mode === 'public' ? (
          <div className="grid grid-2">
            <Field label="Domain" value={values.domain} onChange={(event) => setValues({ ...values, domain: event.target.value })} error={errors.domain} />
            <Field label="E-Mail für TLS-Zertifikat" value={values.acmeEmail} onChange={(event) => setValues({ ...values, acmeEmail: event.target.value })} error={errors.acmeEmail} />
          </div>
        ) : null}
        {mode === 'lan' ? (
          <>
            <div style={{ maxWidth: 480 }}>
              <Field label="LAN-Host oder IP" value={values.lanHost} onChange={(event) => setValues({ ...values, lanHost: event.target.value })} error={errors.lanHost} />
            </div>
            <LanTrustHint
              onOpenDataDir={() => openDataDir().catch(() => undefined)}
              onExportCa={() => exportCa()}
            />
          </>
        ) : null}
        {mode === 'tailscale' ? (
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
        <div className="grid grid-2" style={{ maxWidth: 480 }}>
          <Field label="HTTP-Port" value={values.httpPort} onChange={(event) => setValues({ ...values, httpPort: event.target.value })} error={errors.httpPort} />
          <Field label="HTTPS-Port" value={values.httpsPort} onChange={(event) => setValues({ ...values, httpsPort: event.target.value })} error={errors.httpsPort} />
        </div>
        <Field
          label="Datenordner"
          value={values.dataDir}
          hint="Hier liegen Datenbank, Medien und Backups."
          onChange={(event) => setValues({ ...values, dataDir: event.target.value })}
        />
        <Toggle label="LiveKit aktiv" checked={values.livekitEnabled} onChange={(checked) => setValues({ ...values, livekitEnabled: checked })} />
        <div className="btn-row">
          <Button variant="ghost" onClick={() => void openDataDirFolder()}>
            Datenordner öffnen
          </Button>
          <Button variant="primary" pending={busy === 'save'} disabled={busy !== null} onClick={() => void save()}>
            Speichern und neu starten
          </Button>
        </div>
      </Card>

      <AppUpdateCard />

      <Card title="Registrierung" description="Gilt für die öffentliche Selbstregistrierung.">
        {registrationUnavailable ? (
          <Alert tone="warning">
            Im Native-Modus (M5a) nicht verfügbar — Registrierung kann hier nicht geändert werden.
          </Alert>
        ) : registrationOpen === null ? (
          <p className="muted">Status wird geladen …</p>
        ) : (
          <Toggle
            testId="registration-toggle"
            label="Neue Registrierungen erlauben"
            checked={registrationOpen}
            onChange={(checked) => void changeRegistration(checked)}
          />
        )}
        {registrationBusy ? <p className="muted">Speichern …</p> : null}
        <Alert tone="info">Der Händler kann weiterhin Benutzer anlegen, auch wenn die Registrierung geschlossen ist.</Alert>
      </Card>

      <Card title="Autostart" description="Startet den nativen Server beim Anmelden.">
        {autostart === null ? (
          <p className="muted">Autostart-Status wird geladen …</p>
        ) : !autostart.supported ? (
          <Alert tone="warning">Autostart wird auf diesem System nicht unterstützt.</Alert>
        ) : (
          <div className="stack">
            <Toggle
              testId="native-autostart"
              label="Server beim Anmelden starten"
              checked={autostart.enabled}
              onChange={(checked) => void changeAutostart(checked)}
            />
            <p className="muted">
              Status: {autostart.enabled ? `Aktiv (Task: ${autostart.taskName})` : 'Inaktiv'}
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              Task über den Manager; nach App-Umzug neu setzen.
            </p>
            {autostartBusy ? <p className="muted">Speichern …</p> : null}
            {autostartError !== null ? <Alert>{autostartError}</Alert> : null}
          </div>
        )}
      </Card>

      <ServiceCard />

      <Card title="Firewall" description="Windows-Firewall-Regeln für die Server-Ports.">
        {firewallError !== null ? <Alert>{firewallError}</Alert> : null}
        {firewall === null ? (
          <p className="muted">Status wird geladen …</p>
        ) : (
          <div className="stack">
            <div className="inline" style={{ justifyContent: 'space-between' }}>
              <p>
                Status: <strong>{firewall.active ? 'Regeln aktiv' : 'Regeln nicht aktiv'}</strong>
              </p>
              <span className={`badge ${firewall.active ? 'badge-ok' : 'badge-idle'}`}>
                {firewall.active ? 'geschützt' : 'inaktiv'}
              </span>
            </div>
            {!firewall.supported ? <Alert tone="warning">Firewall-Verwaltung wird auf diesem System nicht unterstützt.</Alert> : null}
            <div className="stack" data-testid="firewall-rules">
              {firewall.rules.map((rule) => (
                <div className="list-row" key={rule.name}>
                  <span className={`lamp ${rule.enabled ? 'lamp-ok' : 'lamp-idle'}`} aria-hidden="true" />
                  <span>{rule.name}</span>
                  <span className={`badge ${rule.enabled ? 'badge-ok' : 'badge-idle'}`} style={{ marginLeft: 'auto' }}>
                    {rule.enabled ? 'aktiv' : 'inaktiv'}
                  </span>
                </div>
              ))}
            </div>
            <Alert tone="info">
              Beim Anwenden fragt Windows nach Administrator-Rechten (UAC). Bitte bestätigen.
            </Alert>
            {firewallConfirm ? (
              <div className="stack">
                <Alert tone="warning">
                  Firewall-Regeln jetzt anwenden? Windows zeigt eine UAC-Abfrage — bitte bestätigen.
                </Alert>
                <div className="btn-row">
                  <Button variant="ghost" onClick={() => setFirewallConfirm(false)}>
                    Abbrechen
                  </Button>
                  <Button data-testid="firewall-apply-confirm" variant="primary" onClick={() => void runFirewall('apply')}>
                    Jetzt anwenden
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="btn-row">
              <Button data-testid="firewall-remove" variant="ghost" pending={firewallBusy === 'remove'} disabled={firewallBusy !== null} onClick={() => void runFirewall('remove')}>
                Entfernen
              </Button>
              <Button data-testid="firewall-apply" variant="primary" pending={firewallBusy === 'apply'} disabled={firewallBusy !== null} onClick={() => setFirewallConfirm(true)}>
                Firewall-Regeln anwenden
              </Button>
            </div>
          </div>
        )}
      </Card>

      <Card
        title="Über Aetos Control Center"
        description="Versionen, Speicherort und Dokumentation."
      >
        <dl className="summary">
          <div>
            <dt>App</dt>
            <dd>
              <span className="badge badge-idle" data-testid="settings-about-app-version">
                {APP_VERSION}
              </span>
            </dd>
          </div>
          <div>
            <dt>Server</dt>
            <dd>
              <span className="badge badge-idle" data-testid="settings-about-server-version">
                {SERVER_VERSION}
              </span>
            </dd>
          </div>
          <div>
            <dt>API</dt>
            <dd>
              <span className="badge badge-idle" data-testid="settings-about-api-version">
                {API_VERSION}
              </span>
            </dd>
          </div>
          <div>
            <dt>Speicherort</dt>
            <dd className="path-value" data-testid="settings-about-datadir">
              {probe.server.dir}
            </dd>
          </div>
        </dl>
        <div className="settings-about">
          <Button variant="secondary" onClick={() => void openDocs()}>
            Deployment-Doku öffnen
          </Button>
          <Button variant="ghost" onClick={() => void openDataDirFolder()}>
            Ordner im Explorer
          </Button>
          <Button
            data-testid="settings-recovery-kit"
            variant="secondary"
            onClick={() => void createRecoveryKit()}
          >
            Wiederherstellungs-Kit erstellen
          </Button>
          <Button variant="ghost" onClick={() => void openRecoveryKitFolder()}>
            Kit-Ordner öffnen
          </Button>
        </div>
        <p className="settings-note">
          Dokumentation: <span className="mono">docs/DEPLOYMENT.md</span> · Runbook:{' '}
          <span className="mono">docs/RUNBOOK.md</span>
        </p>
      </Card>
    </div>
  );
}
