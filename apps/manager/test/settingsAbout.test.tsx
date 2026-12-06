// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  openRecoveryFolder: vi.fn(),
  recoveryKit: vi.fn(),
  exportCa: vi.fn(),
  tailscaleStatus: vi.fn(),
  installTailscale: vi.fn(),
  tailscaleCert: vi.fn(),
  getSettings: vi.fn(),
  setRegistration: vi.fn(),
  nativeAutostartStatus: vi.fn(),
  setNativeAutostart: vi.fn(),
  firewallStatus: vi.fn(),
  applyFirewall: vi.fn(),
  removeFirewall: vi.fn(),
  installDocker: vi.fn(),
  subscribeEvent: vi.fn(() => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { SettingsPage } from '../src/pages/SettingsPage';
import { AboutPage } from '../src/pages/AboutPage';

beforeEach(() => {
  ipc.openExternal.mockResolvedValue(undefined);
  ipc.openDataDir.mockResolvedValue(undefined);
  ipc.openDocs.mockResolvedValue(undefined);
  ipc.openRecoveryFolder.mockResolvedValue(undefined);
  ipc.recoveryKit.mockResolvedValue({
    path: 'C:\\ProgramData\\Nexus\\manager\\recovery-kit-20261206-1200.txt',
    sizeBytes: 2048,
    createdAt: '2026-12-06T12:00:00Z',
  });
  ipc.exportCa.mockResolvedValue('C:\\NexusServer\\caddy-root.crt');
  ipc.tailscaleStatus.mockResolvedValue({
    installed: true,
    running: true,
    hostname: 'server.tailnet.ts.net',
    ipv4: '100.64.0.5',
    httpsEnabled: true,
  });
  ipc.installTailscale.mockResolvedValue(undefined);
  ipc.tailscaleCert.mockResolvedValue({ ok: true, message: 'Zertifikat gespeichert' });
  ipc.nativeAutostartStatus.mockResolvedValue({ supported: true, enabled: false, taskName: 'NexusServer' });
  ipc.setNativeAutostart.mockResolvedValue({ enabled: true });
  ipc.getSettings.mockResolvedValue({ registrationOpen: false });
  ipc.setRegistration.mockResolvedValue({ registrationOpen: true });
  ipc.firewallStatus.mockResolvedValue({
    supported: true,
    active: true,
    rules: [
      { name: 'Nexus HTTP (80)', enabled: true },
      { name: 'Nexus HTTPS (443)', enabled: true },
    ],
  });
  ipc.applyFirewall.mockResolvedValue(undefined);
  ipc.removeFirewall.mockResolvedValue(undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  ipc.writeConfig.mockResolvedValue(undefined);
  ipc.restartStack.mockResolvedValue(undefined);
  ipc.stopStack.mockResolvedValue(undefined);
  ipc.readLogs.mockResolvedValue('log line');
});

describe('Einstellungen – lokale Aktionen', () => {
  it('öffnet den Datenordner über openDataDir (nicht openExternal)', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    fireEvent.click(screen.getByText('Datenordner öffnen'));

    await waitFor(() => expect(ipc.openDataDir).toHaveBeenCalledTimes(1));
    expect(ipc.openExternal).not.toHaveBeenCalled();
  });

  it('zeigt im LAN-Modus den CA-Hinweis, exportiert und öffnet den Ordner', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    fireEvent.click(screen.getByText('LAN'));
    expect(screen.getByTestId('lan-ca-hint')).toBeTruthy();

    fireEvent.click(screen.getByTestId('lan-export-ca'));
    await waitFor(() =>
      expect(screen.getByTestId('lan-ca-path').textContent).toBe('C:\\NexusServer\\caddy-root.crt'),
    );
    expect(ipc.exportCa).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('open-data-dir'));
    await waitFor(() => expect(ipc.openDataDir).toHaveBeenCalledTimes(1));
  });

  it('zeigt im Tailscale-Modus Status und Felder', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    fireEvent.click(screen.getByText(/Tailscale \(privat/));
    await screen.findByTestId('tailscale-panel');
    await waitFor(() =>
      expect((screen.getByTestId('tailscale-host') as HTMLInputElement).value).toBe('server.tailnet.ts.net'),
    );
    expect(screen.getByTestId('tailscale-status').textContent).toContain('100.64.0.5');
  });

  it('zeigt bei fehlgeschlagenem getSettings den Native-Hinweis', async () => {
    ipc.getSettings.mockRejectedValueOnce(new Error('403'));
    render(<SettingsPage probe={makeProbe()} />);
    await waitFor(() =>
      expect(screen.getByText(/Im Native-Modus \(M5a\) nicht verfügbar/)).toBeTruthy(),
    );
    expect(screen.queryByTestId('registration-toggle')).toBeNull();
  });

  it('warnt beim Native-Modus, dass Docker nicht verwendet wird', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    fireEvent.click(screen.getByTestId('native-mode'));
    expect(screen.getByText(/Docker-Stack wird nicht verwendet/)).toBeTruthy();
    expect(screen.getByText(/Neustart nötig/)).toBeTruthy();
    expect(screen.getByText(/Passkeys sind hier nicht verfügbar \(RP-ID\)/)).toBeTruthy();
  });

  it('schaltet den Native-Autostart und zeigt den Task-Namen', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    const toggle = (await screen.findByTestId('native-autostart')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    expect(screen.getByText(/Status: Inaktiv/)).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => expect(ipc.setNativeAutostart).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByText(/Status: Aktiv \(Task: NexusServer\)/)).toBeTruthy());
    expect(screen.getByText(/nach App-Umzug neu setzen/)).toBeTruthy();
  });

  it('schaltet die Registrierung sofort um', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    const toggle = (await screen.findByTestId('registration-toggle')) as HTMLInputElement;
    expect(toggle.checked).toBe(false);

    fireEvent.click(toggle);
    await waitFor(() => expect(ipc.setRegistration).toHaveBeenCalledWith(true));
    await waitFor(() => expect((screen.getByTestId('registration-toggle') as HTMLInputElement).checked).toBe(true));
    expect(screen.getByText(/Der Händler kann weiterhin Benutzer anlegen/)).toBeTruthy();
  });

  it('wendet Firewall-Regeln an und entfernt sie nach Bestätigung', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    await screen.findByTestId('firewall-rules');
    expect(screen.getByTestId('firewall-rules').textContent).toContain('Nexus HTTP (80)');

    fireEvent.click(screen.getByTestId('firewall-apply'));
    const confirm = await screen.findByTestId('firewall-apply-confirm');
    expect(ipc.applyFirewall).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(ipc.applyFirewall).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId('firewall-remove'));
    await waitFor(() => expect(ipc.removeFirewall).toHaveBeenCalledTimes(1));
  });

  it('erstellt das Wiederherstellungs-Kit in den Einstellungen', async () => {
    render(<SettingsPage probe={makeProbe()} />);
    fireEvent.click(screen.getByTestId('settings-recovery-kit'));

    await waitFor(() => expect(ipc.recoveryKit).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Wiederherstellungs-Kit erstellt:.*recovery-kit-/)).toBeTruthy();
  });
});

describe('Über & Hilfe – Doku', () => {
  it('öffnet die lokale Deployment-Doku über openDocs', async () => {
    render(<AboutPage probe={makeProbe()} />);
    fireEvent.click(screen.getByText('Deployment-Anleitung öffnen'));

    await waitFor(() => expect(ipc.openDocs).toHaveBeenCalledTimes(1));
    expect(ipc.openExternal).not.toHaveBeenCalled();
  });

  it('erstellt das Wiederherstellungs-Kit und zeigt den Pfad', async () => {
    render(<AboutPage probe={makeProbe()} />);
    fireEvent.click(screen.getByTestId('recovery-kit-create'));

    await waitFor(() => expect(ipc.recoveryKit).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('recovery-kit-path').textContent).toContain('recovery-kit-'),
    );

    fireEvent.click(screen.getByTestId('recovery-kit-open'));
    await waitFor(() => expect(ipc.openRecoveryFolder).toHaveBeenCalledTimes(1));
  });

  it('zeigt einen Fehler, wenn das Kit nicht erstellt werden kann', async () => {
    ipc.recoveryKit.mockRejectedValueOnce(new Error('Kit-Ordner gesperrt'));
    render(<AboutPage probe={makeProbe()} />);
    fireEvent.click(screen.getByTestId('recovery-kit-create'));

    await waitFor(() => expect(screen.getByText(/Kit-Ordner gesperrt/)).toBeTruthy());
    expect(screen.queryByTestId('recovery-kit-path')).toBeNull();
  });
});
