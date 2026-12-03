// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EnvProbe, ServiceStatus } from '../src/lib/ipc';
import { makeProbe } from './fixtures';

const ipc = vi.hoisted(() => ({
  probe: vi.fn(),
  prepareServer: vi.fn(),
  writeConfig: vi.fn(),
  startStack: vi.fn(),
  stopStack: vi.fn(),
  restartStack: vi.fn(),
  stackStatus: vi.fn(),
  readLogs: vi.fn(),
  createAdmin: vi.fn(),
  pairing: vi.fn(),
  openExternal: vi.fn(),
  openDataDir: vi.fn(),
  openDocs: vi.fn(),
  exportCa: vi.fn(),
  tailscaleStatus: vi.fn(),
  installTailscale: vi.fn(),
  tailscaleCert: vi.fn(),
  nativeProbe: vi.fn(),
  nativePrepare: vi.fn(),
  nativeStart: vi.fn(),
  nativeStop: vi.fn(),
  nativeRestart: vi.fn(),
  nativeStatus: vi.fn(),
  nativeLogs: vi.fn(),
  nativeAutostartStatus: vi.fn(),
  installDocker: vi.fn(),
  subscribeEvent: vi.fn(() => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { Wizard } from '../src/pages/Wizard';

const RUNNING: ServiceStatus[] = [
  { name: 'api', state: 'running', health: 'healthy' },
  { name: 'postgres', state: 'running', health: 'healthy' },
];

function renderWizard(probe: EnvProbe, onDone = vi.fn()) {
  render(<Wizard probe={probe} onDone={onDone} />);
  return onDone;
}

function next(): void {
  fireEvent.click(screen.getByTestId('wizard-next'));
}

beforeEach(() => {
  ipc.probe.mockResolvedValue(makeProbe());
  ipc.prepareServer.mockResolvedValue(undefined);
  ipc.writeConfig.mockResolvedValue(undefined);
  ipc.startStack.mockResolvedValue(undefined);
  ipc.stopStack.mockResolvedValue(undefined);
  ipc.restartStack.mockResolvedValue(undefined);
  ipc.stackStatus.mockResolvedValue(RUNNING);
  ipc.createAdmin.mockResolvedValue(undefined);
  ipc.openExternal.mockResolvedValue(undefined);
  ipc.openDataDir.mockResolvedValue(undefined);
  ipc.openDocs.mockResolvedValue(undefined);
  ipc.exportCa.mockResolvedValue('C:\\NexusServer\\caddy-root.crt');
  ipc.tailscaleStatus.mockResolvedValue({
    installed: true,
    running: true,
    hostname: 'server.tailnet.ts.net',
    ipv4: '100.64.0.5',
    httpsEnabled: true,
  });
  ipc.installTailscale.mockResolvedValue(undefined);
  ipc.tailscaleCert.mockResolvedValue({
    ok: true,
    message: 'Zertifikat gespeichert',
    certPath: 'C:\\NexusServer\\ts.crt',
    keyPath: 'C:\\NexusServer\\ts.key',
  });
  ipc.installDocker.mockResolvedValue(undefined);
  ipc.nativeProbe.mockResolvedValue({
    supported: true,
    binariesInstalled: true,
    running: false,
    ports: { http: 18080 },
  });
  ipc.nativePrepare.mockResolvedValue({ ok: true, components: [] });
  ipc.nativeStatus.mockResolvedValue({ running: false, services: [] });
  ipc.nativeLogs.mockResolvedValue([]);
  ipc.nativeAutostartStatus.mockResolvedValue({ supported: true, enabled: false, taskName: 'NexusServer' });
  ipc.nativeStart.mockResolvedValue(undefined);
  ipc.nativeStop.mockResolvedValue(undefined);
  ipc.nativeRestart.mockResolvedValue(undefined);
  ipc.pairing.mockResolvedValue({
    url: 'http://localhost:80',
    deepLink: 'nexus://connect?url=http%3A%2F%2Flocalhost%3A80',
    qrPngDataUrl: 'data:image/png;base64,AAAA',
  });
});

async function advanceToAdmin(): Promise<void> {
  next(); // 0 → 1
  next(); // 1 → 2
  next(); // 2 → 3
  fireEvent.click(screen.getByTestId('wizard-start'));
  await screen.findByTestId('admin-handle');
}

describe('Wizard – Voraussetzungen', () => {
  it('zeigt Docker-Installation, installiert und prüft erneut', async () => {
    renderWizard(
      makeProbe({
        docker: { installed: false, running: false, version: null, compose: null },
      }),
    );

    expect(screen.getByTestId('probe-docker').textContent).toContain('Nicht installiert');
    fireEvent.click(screen.getByTestId('install-docker'));

    await waitFor(() => expect(ipc.installDocker).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(ipc.probe).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByTestId('install-docker')).toBeNull(),
    );
    expect(screen.getByText('Alle Voraussetzungen erfüllt.')).toBeTruthy();
  });
});

describe('Wizard – Modus und Felder', () => {
  it('LAN zeigt LAN-Host, öffentlich zeigt Domain + E-Mail', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-lan'));
    next();
    expect(screen.getByTestId('field-lan-host')).toBeTruthy();
    expect(screen.queryByTestId('field-domain')).toBeNull();

    fireEvent.click(screen.getByText('Zurück'));
    fireEvent.click(screen.getByTestId('mode-public'));
    next();
    expect(screen.getByTestId('field-domain')).toBeTruthy();
    expect(screen.getByTestId('field-acme-email')).toBeTruthy();
    expect(screen.queryByTestId('field-lan-host')).toBeNull();
  });

  it('Lokal erklärt 127.0.0.1, öffentlich nennt Ports 80/443', async () => {
    renderWizard(makeProbe());
    next();
    expect(screen.getAllByText(/127\.0\.0\.1/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByTestId('mode-public'));
    expect(screen.getByText(/Ports 80\/443 müssen erreichbar/)).toBeTruthy();
    next();
    expect(screen.getAllByText(/Domain zeigt auf diesen Server/).length).toBeGreaterThan(0);
    expect(screen.getByText(/ACME-Fehlern Domain\/DNS prüfen/)).toBeTruthy();
  });

  it('LAN zeigt CA-Export, /rtc-Hinweis und Port-Hinweis', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-lan'));
    next();

    expect(screen.getByTestId('lan-ca-hint')).toBeTruthy();
    expect(screen.getByText(/Kein DNS-Eintrag nötig/)).toBeTruthy();
    expect(screen.getByText(/Sprachserver läuft über denselben/)).toBeTruthy();
    expect(screen.getByText(/:8443/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('lan-export-ca'));
    await waitFor(() =>
      expect(screen.getByTestId('lan-ca-path').textContent).toBe('C:\\NexusServer\\caddy-root.crt'),
    );
    expect(ipc.exportCa).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Vertrauenswürdige/)).toBeTruthy();
    expect(ipc.openExternal).not.toHaveBeenCalled();
  });

  it('zeigt CA-Export-Fehler und erlaubt Erneut versuchen', async () => {
    ipc.exportCa.mockRejectedValueOnce(new Error('Server läuft nicht'));
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-lan'));
    next();

    fireEvent.click(screen.getByTestId('lan-export-ca'));
    await waitFor(() => expect(screen.getByText(/Server läuft nicht/)).toBeTruthy());
    expect(screen.getByText(/Was tun\?/)).toBeTruthy();
    expect(screen.queryByTestId('lan-ca-path')).toBeNull();

    fireEvent.click(screen.getByTestId('lan-export-ca'));
    await waitFor(() => expect(screen.getByTestId('lan-ca-path')).toBeTruthy());
    expect(ipc.exportCa).toHaveBeenCalledTimes(2);
  });

  it('warnt bei LAN-IP, nicht bei Hostname (kein Blocker)', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-lan'));
    next();

    expect(screen.queryByText(/Passkeys\/WebAuthn benötigen einen Hostnamen/)).toBeNull();
    fireEvent.change(screen.getByTestId('field-lan-host'), { target: { value: '192.168.1.20' } });
    expect(screen.getByText(/Passkeys\/WebAuthn benötigen einen Hostnamen/)).toBeTruthy();
    fireEvent.change(screen.getByTestId('field-lan-host'), { target: { value: 'nexus.local' } });
    expect(screen.queryByText(/Passkeys\/WebAuthn benötigen einen Hostnamen/)).toBeNull();
  });

  it('Tailscale: Status, Host/Zertifikat und writeConfig', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-tailscale'));
    next();

    await screen.findByTestId('tailscale-panel');
    await waitFor(() =>
      expect((screen.getByTestId('tailscale-host') as HTMLInputElement).value).toBe('server.tailnet.ts.net'),
    );
    expect(screen.getByTestId('tailscale-status').textContent).toContain('100.64.0.5');
    expect((screen.getByTestId('tailscale-use-cert') as HTMLInputElement).checked).toBe(true);

    fireEvent.change(screen.getByTestId('tailscale-host'), {
      target: { value: 'custom.tailnet.ts.net' },
    });
    fireEvent.change(screen.getByTestId('tailscale-ip'), { target: { value: '192.168.1.10' } });
    expect(screen.getByText(/Keine Tailnet-Adresse \(100\.64\.0\.0\/10\)/)).toBeTruthy();
    fireEvent.change(screen.getByTestId('tailscale-ip'), { target: { value: '100.64.0.5' } });
    expect(screen.queryByText(/Keine Tailnet-Adresse/)).toBeNull();
    fireEvent.click(screen.getByTestId('tailscale-cert'));
    await waitFor(() =>
      expect(screen.getByTestId('tailscale-cert-result').textContent).toBe('Zertifikat gespeichert'),
    );
    expect(ipc.tailscaleCert).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('tailscale-use-cert'));
    expect(screen.getByText(/Eigene CA — Zertifikat auf den Geräten vertrauen/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('tailscale-use-cert'));

    next();
    fireEvent.click(screen.getByTestId('wizard-start'));
    await screen.findByTestId('admin-handle');
    expect(ipc.writeConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'tailscale',
        tailscale: expect.objectContaining({ host: 'custom.tailnet.ts.net', useCert: true }),
      }),
    );
  });

  it('Tailscale: Installations-Button ruft installTailscale und prüft erneut', async () => {
    ipc.tailscaleStatus
      .mockResolvedValueOnce({
        installed: false,
        running: false,
        hostname: null,
        ipv4: null,
        httpsEnabled: null,
      })
      .mockResolvedValue({
        installed: true,
        running: true,
        hostname: 'server.tailnet.ts.net',
        ipv4: '100.64.0.5',
        httpsEnabled: true,
      });
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-tailscale'));
    next();

    fireEvent.click(await screen.findByTestId('install-tailscale'));
    await waitFor(() => expect(ipc.installTailscale).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('install-tailscale')).toBeNull());
  });

  it('Nativ: Karte wählbar, Panel sichtbar und writeConfig mit mode native', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('native-mode'));
    next();

    await screen.findByTestId('native-panel');
    expect(screen.getByTestId('native-components')).toBeTruthy();
    expect(screen.getByTestId('native-status')).toBeTruthy();

    next();
    fireEvent.click(screen.getByTestId('wizard-start'));
    await screen.findByTestId('admin-handle');
    expect(ipc.writeConfig).toHaveBeenCalledWith(expect.objectContaining({ mode: 'native' }));
  });

  it('Nativ: Start ohne Firewall-Haken blockiert, mit Haken startStack mit Flag', async () => {
    ipc.nativeProbe.mockResolvedValue({
      supported: true,
      binariesInstalled: true,
      running: false,
      ports: { http: 18080 },
      firewallActive: false,
    });
    ipc.nativeStatus.mockResolvedValue({ running: false, services: [], firewallActive: false });
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('native-mode'));
    next();
    await screen.findByTestId('native-panel');
    await waitFor(() => expect(screen.getByTestId('native-allow-no-firewall')).toBeTruthy());

    next();
    fireEvent.click(screen.getByTestId('wizard-start'));
    await waitFor(() => expect(screen.getByText(/Firewall zuerst anwenden/)).toBeTruthy());
    expect(ipc.startStack).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('native-allow-no-firewall'));
    fireEvent.click(screen.getByTestId('wizard-start'));
    await screen.findByTestId('admin-handle');
    expect(ipc.startStack).toHaveBeenCalledWith({ allowWithoutFirewall: true });
  });

  it('Native-Netzwerk: Auswahl steuert Felder, validiert und schreibt Payload', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('native-mode'));
    next();
    await screen.findByTestId('native-panel');

    fireEvent.click(screen.getByTestId('native-network-lan'));
    expect(screen.getByTestId('field-lan-host')).toBeTruthy();
    fireEvent.change(screen.getByTestId('field-lan-host'), { target: { value: '' } });
    next();
    expect(screen.getByText(/Bitte den Namen oder die IP dieses Servers im LAN angeben/)).toBeTruthy();

    fireEvent.change(screen.getByTestId('field-lan-host'), { target: { value: 'nexus.local' } });
    fireEvent.change(screen.getByTestId('field-https-port'), { target: { value: '8443' } });
    next();
    fireEvent.click(screen.getByTestId('wizard-start'));
    await screen.findByTestId('admin-handle');

    expect(ipc.writeConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'native',
        native: expect.objectContaining({
          network: 'lan',
          lanHost: 'nexus.local',
          ports: { http: 80, https: 8443 },
        }),
      }),
    );
  });

  it('Native-Netzwerk: Tailscale zeigt Host/IP/Zertifikat, Public Domain/ACME', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('native-mode'));
    next();
    await screen.findByTestId('native-panel');

    fireEvent.click(screen.getByTestId('native-network-tailscale'));
    expect(screen.getByTestId('tailscale-host')).toBeTruthy();
    expect(screen.getByTestId('tailscale-use-cert')).toBeTruthy();

    fireEvent.click(screen.getByTestId('native-network-public'));
    expect(screen.getByTestId('field-domain')).toBeTruthy();
    expect(screen.getByTestId('field-acme-email')).toBeTruthy();
    expect(screen.getByText(/DNS muss auf diesen Server zeigen/)).toBeTruthy();
  });

  it('validiert Domain, Ports und gleiche Ports inline', async () => {
    renderWizard(makeProbe());
    next();
    fireEvent.click(screen.getByTestId('mode-public'));
    next();

    fireEvent.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('Bitte eine Domain angeben.')).toBeTruthy();
    expect(screen.getByText('Bitte eine E-Mail für das TLS-Zertifikat angeben.')).toBeTruthy();

    fireEvent.change(screen.getByTestId('field-domain'), { target: { value: 'chat.example.com' } });
    fireEvent.change(screen.getByTestId('field-acme-email'), { target: { value: 'admin@example.com' } });
    fireEvent.change(screen.getByTestId('field-https-port'), { target: { value: '80' } });
    fireEvent.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('HTTPS- und HTTP-Port müssen unterschiedlich sein.')).toBeTruthy();

    fireEvent.change(screen.getByTestId('field-https-port'), { target: { value: '443' } });
    fireEvent.click(screen.getByTestId('wizard-next'));
    expect(screen.getByText('Deine Konfiguration')).toBeTruthy();
    expect(screen.getByText('https://chat.example.com')).toBeTruthy();
  });
});

describe('Wizard – Einrichtung', () => {
  it('ruft prepare → config → start in Reihenfolge und pollt den Status', async () => {
    renderWizard(makeProbe());
    next();
    next();
    next();
    fireEvent.click(screen.getByTestId('wizard-start'));

    await screen.findByTestId('admin-handle');
    expect(ipc.prepareServer).toHaveBeenCalledTimes(1);
    expect(ipc.writeConfig).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'local', ports: { http: 80, https: 443 } }),
    );
    expect(ipc.startStack).toHaveBeenCalledTimes(1);
    expect(ipc.stackStatus).toHaveBeenCalled();

    const order = [
      ipc.prepareServer.mock.invocationCallOrder[0],
      ipc.writeConfig.mock.invocationCallOrder[0],
      ipc.startStack.mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => (a ?? 0) - (b ?? 0)));
  });

  it('zeigt Fehler mit Was-tun und erlaubt Retry', async () => {
    ipc.prepareServer.mockRejectedValueOnce(new Error('Docker nicht erreichbar'));
    renderWizard(makeProbe());
    next();
    next();
    next();
    fireEvent.click(screen.getByTestId('wizard-start'));

    await waitFor(() => expect(screen.getByText(/Docker nicht erreichbar/)).toBeTruthy());
    expect(screen.getByText(/Was tun\?/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('wizard-start'));
    await screen.findByTestId('admin-handle');
    expect(ipc.prepareServer).toHaveBeenCalledTimes(2);
  });
});

describe('Wizard – Admin und Pairing', () => {
  it('validiert Passwort (min. 12, Gleichheit) und legt Admin an', async () => {
    renderWizard(makeProbe());
    await advanceToAdmin();

    fireEvent.click(screen.getByTestId('admin-create'));
    expect(screen.getByText('Bitte einen Administrator-Namen angeben.')).toBeTruthy();

    fireEvent.change(screen.getByTestId('admin-handle'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByTestId('admin-password'), { target: { value: 'kurz' } });
    fireEvent.change(screen.getByTestId('admin-confirm'), { target: { value: 'kurz' } });
    fireEvent.click(screen.getByTestId('admin-create'));
    expect(screen.getByText(/mindestens 12 Zeichen/)).toBeTruthy();

    fireEvent.change(screen.getByTestId('admin-password'), { target: { value: 'langes-passwort' } });
    fireEvent.change(screen.getByTestId('admin-confirm'), { target: { value: 'anderes-passwort' } });
    fireEvent.click(screen.getByTestId('admin-create'));
    expect(screen.getByText('Die Passwörter stimmen nicht überein.')).toBeTruthy();

    fireEvent.change(screen.getByTestId('admin-confirm'), { target: { value: 'langes-passwort' } });
    fireEvent.click(screen.getByTestId('admin-create'));

    await screen.findByTestId('pairing-url');
    expect(ipc.createAdmin).toHaveBeenCalledWith({ handle: 'admin', password: 'langes-passwort' });
  });

  it('zeigt URL/QR/Deep-Link, kopiert und öffnet den Browser', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });

    renderWizard(makeProbe());
    await advanceToAdmin();
    fireEvent.change(screen.getByTestId('admin-handle'), { target: { value: 'admin' } });
    fireEvent.change(screen.getByTestId('admin-password'), { target: { value: 'langes-passwort' } });
    fireEvent.change(screen.getByTestId('admin-confirm'), { target: { value: 'langes-passwort' } });
    fireEvent.click(screen.getByTestId('admin-create'));

    const url = await screen.findByTestId('pairing-url');
    expect(url.textContent).toBe('http://localhost:80');
    expect(screen.getByTestId('pairing-qr').getAttribute('src')).toBe('data:image/png;base64,AAAA');

    fireEvent.click(screen.getByTestId('pairing-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('http://localhost:80'));
    fireEvent.click(screen.getByTestId('pairing-copy-deeplink'));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith('nexus://connect?url=http%3A%2F%2Flocalhost%3A80'),
    );

    fireEvent.click(screen.getByText('Im Browser öffnen'));
    await waitFor(() => expect(ipc.openExternal).toHaveBeenCalledWith('http://localhost:80'));
  });
});
