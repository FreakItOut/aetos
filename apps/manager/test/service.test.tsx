// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  serviceStatus: vi.fn(),
  installService: vi.fn(),
  uninstallService: vi.fn(),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { ServiceCard, stateLabel } from '../src/components/ServiceCard';
import type { ServiceInstallStatus } from '../src/lib/ipc';

const NOT_INSTALLED: ServiceInstallStatus = {
  supported: true,
  installed: false,
  state: 'notInstalled',
  name: 'AetosServer',
  displayName: 'Aetos Server (Nexus Native)',
  binary: '"C:\\Program Files\\Aetos\\nexus-manager.exe" --native-service',
  tasksActive: true,
  accountReady: true,
  logPath: 'C:\\ProgramData\\Nexus\\service.log',
};

const RUNNING: ServiceInstallStatus = {
  ...NOT_INSTALLED,
  installed: true,
  state: 'running',
  tasksActive: false,
};

describe('ServiceCard – Windows-Dienst', () => {
  beforeEach(() => {
    ipc.serviceStatus.mockResolvedValue(NOT_INSTALLED);
    ipc.installService.mockResolvedValue(RUNNING);
    ipc.uninstallService.mockResolvedValue(NOT_INSTALLED);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('zeigt „nicht installiert" und die dauerhaften Tasks als Fallback', async () => {
    render(<ServiceCard />);
    await screen.findByTestId('service-card');

    expect(screen.getByTestId('service-state').textContent).toBe('nicht installiert');
    expect(screen.getByTestId('service-binary').textContent).toContain('--native-service');
    expect(screen.getByText(/Fallback-Tasks: aktiv/)).toBeTruthy();
    expect(screen.getByTestId('service-install')).toBeTruthy();
    expect(screen.queryByTestId('service-uninstall')).toBeNull();
  });

  it('installiert erst nach Bestätigung (ein Klick, dann UAC-Hinweis)', async () => {
    render(<ServiceCard />);
    await screen.findByTestId('service-card');

    // Erster Klick: nur Bestätigung, noch kein Aufruf.
    fireEvent.click(screen.getByTestId('service-install'));
    expect(ipc.installService).not.toHaveBeenCalled();
    expect(screen.getByText(/Dienst jetzt installieren\?/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('service-install-confirm'));
    await waitFor(() => expect(ipc.installService).toHaveBeenCalledTimes(1));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByTestId('service-state').textContent).toBe('läuft'),
    );
    expect(screen.getByText(/Autostart und Watchdog laufen jetzt über den Dienst/)).toBeTruthy();
  });

  it('bricht ohne Bestätigung ab', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<ServiceCard />);
    await screen.findByTestId('service-card');

    fireEvent.click(screen.getByTestId('service-install'));
    fireEvent.click(screen.getByTestId('service-install-confirm'));
    expect(ipc.installService).not.toHaveBeenCalled();
  });

  it('entfernt den Dienst und aktiviert die Tasks wieder', async () => {
    ipc.serviceStatus.mockResolvedValue(RUNNING);
    render(<ServiceCard />);
    await screen.findByTestId('service-card');
    expect(screen.getByText(/Fallback-Tasks: deaktiviert/)).toBeTruthy();

    fireEvent.click(screen.getByTestId('service-uninstall'));
    fireEvent.click(screen.getByTestId('service-uninstall-confirm'));
    await waitFor(() => expect(ipc.uninstallService).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('service-state').textContent).toBe('nicht installiert'),
    );
    expect(screen.getByText(/wieder als Tasks/)).toBeTruthy();
  });

  it('zeigt den Rollback-Fehler und lädt den echten Status nach', async () => {
    ipc.installService.mockRejectedValueOnce(
      new Error('Dienst AetosServer konnte nicht installiert werden: UAC abgelehnt. Die Tasks bleiben als Fallback aktiv.'),
    );
    render(<ServiceCard />);
    await screen.findByTestId('service-card');

    fireEvent.click(screen.getByTestId('service-install'));
    fireEvent.click(screen.getByTestId('service-install-confirm'));

    await waitFor(() =>
      expect(screen.getByText(/UAC abgelehnt/)).toBeTruthy(),
    );
    expect(screen.getByText(/Was tun\?/)).toBeTruthy();
    // Status wurde erneut gelesen (Fehlerpfad), Karte bleibt bedienbar.
    expect(ipc.serviceStatus.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect((screen.getByTestId('service-install') as HTMLButtonElement).disabled).toBe(false);
  });

  it('sperrt die Installation, wenn das Dienstkonto den Datenordner nicht lesen darf', async () => {
    ipc.serviceStatus.mockResolvedValue({
      ...NOT_INSTALLED,
      accountReady: false,
      accountHint:
        'Der Datenordner C:\\ProgramData\\Nexus gehört nur dem aktuellen Benutzer (ACL-Härtung). Der Dienst läuft als LocalSystem und kann ihn weder lesen noch beschreiben.',
    });
    render(<ServiceCard />);
    await screen.findByTestId('service-card');

    expect(screen.getByText(/Dienstkonto kann den Datenordner nicht lesen/)).toBeTruthy();
    expect((screen.getByTestId('service-install') as HTMLButtonElement).disabled).toBe(true);
  });

  it('bildet jeden Zustand auf eine verständliche Bezeichnung ab', () => {
    expect(stateLabel('notInstalled')).toBe('nicht installiert');
    expect(stateLabel('running')).toBe('läuft');
    expect(stateLabel('stopped')).toBe('gestoppt');
    expect(stateLabel('starting')).toBe('startet');
    expect(stateLabel('unknown')).toBe('unbekannt');
  });
});
