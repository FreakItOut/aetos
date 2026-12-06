// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  nativeProbe: vi.fn(),
  nativePrepare: vi.fn(),
  nativeStart: vi.fn(),
  nativeStop: vi.fn(),
  nativeRestart: vi.fn(),
  nativeStatus: vi.fn(),
  nativeLogs: vi.fn(),
  nativeAutostartStatus: vi.fn(),
  nativeServiceControls: vi.fn(),
  nativeServiceAction: vi.fn(),
  applyFirewall: vi.fn(),
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { NativePanel } from '../src/components/NativePanel';

beforeEach(() => {
  ipc.nativeProbe.mockResolvedValue({
    supported: true,
    binariesInstalled: true,
    running: true,
    ports: { http: 18080 },
    firewallActive: true,
  });
  ipc.nativePrepare.mockResolvedValue({
    ok: true,
    components: [
      { name: 'Node', version: '22.12.0', installed: true },
      { name: 'PostgreSQL', version: '17.2', installed: true },
      { name: 'Caddy', version: '2.9', installed: false },
    ],
  });
  ipc.nativeStart.mockResolvedValue({ warnings: [] });
  ipc.nativeStop.mockResolvedValue(undefined);
  ipc.nativeRestart.mockResolvedValue(undefined);
  ipc.nativeStatus.mockResolvedValue({
    running: true,
    services: [
      { name: 'api', state: 'running', health: 'healthy', pid: 1234 },
      { name: 'postgres', state: 'running', health: 'healthy', pid: 1235 },
    ],
    firewallActive: true,
  });
  ipc.nativeLogs.mockResolvedValue(['line one', 'line two']);
  ipc.nativeAutostartStatus.mockResolvedValue({ supported: true, enabled: false, taskName: 'NexusServer' });
  ipc.nativeServiceControls.mockResolvedValue([
    {
      name: 'postgres',
      supported: true,
      managed: true,
      running: true,
      pid: 1235,
      actions: ['stop', 'start', 'restart'],
    },
    {
      name: 'api',
      supported: true,
      managed: true,
      running: true,
      pid: 1234,
      actions: ['stop'],
      reason: 'Einzelstart nicht unterstützt: Der API-Prozess braucht Env/Tokens aus dem Stack-Start.',
    },
  ]);
  ipc.nativeServiceAction.mockResolvedValue({
    name: 'postgres',
    action: 'restart',
    ok: true,
    pid: 999,
    message: 'postgres neu gestartet (PID 1235 → 999).',
  });
  ipc.applyFirewall.mockResolvedValue(undefined);
});

describe('NativePanel', () => {
  it('lädt Komponenten mit Fortschritt und zeigt Status/Version', async () => {
    let progressHandler: ((payload: unknown) => void) | null = null;
    ipc.subscribeEvent.mockImplementation((event: string, handler: (payload: unknown) => void) => {
      if (event === 'native:progress') progressHandler = handler;
      return () => undefined;
    });
    render(<NativePanel />);
    await screen.findByTestId('native-status');

    fireEvent.click(screen.getByTestId('native-prepare'));
    act(() => progressHandler?.({ step: 'download', message: 'Lade Node', percent: 30 }));
    expect(screen.getByTestId('native-progress').textContent).toContain('Lade Node');

    await waitFor(() => expect(ipc.nativePrepare).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('22.12.0')).toBeTruthy());
    expect(screen.getByTestId('native-component-Caddy').textContent).toContain('nicht geladen');
  });

  it('rendert Prozessliste mit PID/Health', async () => {
    render(<NativePanel />);
    const status = await screen.findByTestId('native-status');
    await waitFor(() => expect(status.textContent).toContain('PID 1234'));
    expect(status.textContent).toContain('healthy');
  });

  it('startet, stoppt und startet neu', async () => {
    render(<NativePanel />);
    await screen.findByTestId('native-status');

    fireEvent.click(screen.getByTestId('native-start'));
    await waitFor(() => expect(ipc.nativeStart).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('native-stop'));
    await waitFor(() => expect(ipc.nativeStop).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('native-restart'));
    await waitFor(() => expect(ipc.nativeRestart).toHaveBeenCalledTimes(1));
  });

  it('zeigt Logs je Dienst', async () => {
    render(<NativePanel />);
    await waitFor(() => expect(screen.getByTestId('native-logs').textContent).toContain('line one'));

    fireEvent.change(screen.getByDisplayValue('API-Server'), { target: { value: 'postgres' } });
    await waitFor(() => expect(ipc.nativeLogs).toHaveBeenCalledWith('postgres', 200));
  });

  it('zeigt Firewall-Banner und aktiviert die Regeln', async () => {
    let active = false;
    ipc.nativeProbe.mockImplementation(async () => ({
      supported: true,
      binariesInstalled: true,
      running: true,
      ports: { http: 18080 },
      firewallActive: active,
    }));
    ipc.nativeStatus.mockImplementation(async () => ({
      running: true,
      services: [{ name: 'api', state: 'running', health: 'healthy', pid: 1 }],
      firewallActive: active,
    }));
    ipc.applyFirewall.mockImplementation(async () => {
      active = true;
    });

    render(<NativePanel />);
    await waitFor(() => expect(screen.getByText(/RTC-Port 17881 ist im LAN erreichbar/)).toBeTruthy());
    fireEvent.click(screen.getByTestId('native-firewall-apply'));
    await waitFor(() => expect(ipc.applyFirewall).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Firewall aktiv (nur Loopback).')).toBeTruthy());
  });

  it('zeigt Warnungen aus nativeStart', async () => {
    ipc.nativeStart.mockResolvedValue({ warnings: ['Port 17881 belegt — RTC evtl. nicht erreichbar.'] });
    render(<NativePanel />);
    await screen.findByTestId('native-status');

    fireEvent.click(screen.getByTestId('native-start'));
    await waitFor(() =>
      expect(screen.getByText(/Port 17881 belegt/)).toBeTruthy(),
    );
  });

  it('zeigt bei gestopptem Server nur Starten, dann Stoppen', async () => {
    ipc.nativeProbe
      .mockResolvedValueOnce({
        supported: true,
        binariesInstalled: true,
        running: false,
        ports: { http: 18080 },
        firewallActive: true,
      })
      .mockResolvedValue({
        supported: true,
        binariesInstalled: true,
        running: true,
        ports: { http: 18080 },
        firewallActive: true,
      });
    ipc.nativeStatus
      .mockResolvedValueOnce({ running: false, services: [], firewallActive: true })
      .mockResolvedValue({
        running: true,
        services: [{ name: 'api', state: 'running', health: 'healthy', pid: 5 }],
        firewallActive: true,
      });
    render(<NativePanel />);

    await screen.findByTestId('native-status');
    expect(screen.getByTestId('native-start')).toBeTruthy();
    expect(screen.queryByTestId('native-stop')).toBeNull();

    fireEvent.click(screen.getByTestId('native-start'));
    await waitFor(() => expect(ipc.nativeStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId('native-stop')).not.toBeNull());
  });

  it('zeigt Komponenten aus nativeProbe (installiert/fehlend)', async () => {
    ipc.nativeProbe.mockResolvedValue({
      supported: true,
      binariesInstalled: true,
      running: true,
      ports: { http: 18080 },
      firewallActive: true,
      components: [
        { name: 'Node', version: '22.12.0', installed: true },
        { name: 'Garnet', version: '1.0.0', installed: false },
      ],
    });
    render(<NativePanel />);

    const components = await screen.findByTestId('native-components');
    await waitFor(() => expect(components.textContent).toContain('22.12.0'));
    expect(components.textContent).toContain('nicht geladen');
  });

  it('zeigt den Autostart-Status', async () => {
    render(<NativePanel />);
    const autostart = await screen.findByTestId('native-autostart-status');
    expect(autostart.textContent).toContain('Autostart: Inaktiv');
  });

  it('startet nach Stop sofort wieder (Start enabled)', async () => {
    ipc.nativeStatus
      .mockResolvedValueOnce({
        running: true,
        services: [{ name: 'api', state: 'running', health: 'healthy', pid: 1 }],
        firewallActive: true,
      })
      .mockResolvedValue({
        running: false,
        services: [],
        firewallActive: true,
      });
    render(<NativePanel />);
    await screen.findByTestId('native-stop');

    fireEvent.click(screen.getByTestId('native-stop'));
    await waitFor(() => expect(ipc.nativeStop).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByTestId('native-start') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('native-stop')).toBeNull();
  });

  it('blockiert Start ohne Firewall, erlaubt ihn mit Haken', async () => {
    ipc.nativeProbe.mockResolvedValue({
      supported: true,
      binariesInstalled: true,
      running: false,
      ports: { http: 18080 },
      firewallActive: false,
    });
    ipc.nativeStatus.mockResolvedValue({ running: false, services: [], firewallActive: false });
    render(<NativePanel />);

    await screen.findByTestId('native-status');
    expect((screen.getByTestId('native-start') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTestId('native-allow-no-firewall'));
    expect((screen.getByTestId('native-start') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('native-start'));
    await waitFor(() =>
      expect(ipc.nativeStart).toHaveBeenCalledWith({ allowWithoutFirewall: true }),
    );
  });

  it('startet mit aktiver Firewall ohne Flag', async () => {
    render(<NativePanel />);
    await screen.findByTestId('native-status');
    fireEvent.click(screen.getByTestId('native-start'));
    await waitFor(() => expect(ipc.nativeStart).toHaveBeenCalledWith());
    expect(ipc.nativeStart).not.toHaveBeenCalledWith({ allowWithoutFirewall: true });
  });

  it('zeigt bei IPC-Timeout Fehler und Retry', async () => {
    ipc.nativeStatus.mockRejectedValueOnce(new Error('Server antwortet nicht — erneut versuchen.'));
    render(<NativePanel />);
    await waitFor(() => expect(screen.getByText(/Server antwortet nicht/)).toBeTruthy());

    fireEvent.click(screen.getByTestId('native-retry'));
    await waitFor(() => expect(screen.getByTestId('native-status').textContent).toContain('PID 1234'));
  });

  it('reicht allowWithoutFirewall an Restart durch', async () => {
    ipc.nativeProbe.mockResolvedValue({
      supported: true,
      binariesInstalled: true,
      running: true,
      ports: { http: 18080 },
      firewallActive: false,
    });
    ipc.nativeStatus.mockResolvedValue({
      running: true,
      services: [{ name: 'api', state: 'running', health: 'healthy', pid: 1 }],
      firewallActive: false,
    });
    render(<NativePanel />);
    await screen.findByTestId('native-stop');
    fireEvent.click(screen.getByTestId('native-allow-no-firewall'));
    fireEvent.click(screen.getByTestId('native-restart'));
    await waitFor(() =>
      expect(ipc.nativeRestart).toHaveBeenCalledWith({ allowWithoutFirewall: true }),
    );
  });

  it('zeigt Fehler mit Retry', async () => {
    ipc.nativePrepare.mockRejectedValueOnce(new Error('Hash mismatch'));
    render(<NativePanel />);
    await screen.findByTestId('native-status');

    fireEvent.click(screen.getByTestId('native-prepare'));
    await waitFor(() => expect(screen.getByText(/Hash mismatch/)).toBeTruthy());
    expect(screen.getByText(/Was tun\?/)).toBeTruthy();
    expect(screen.getByTestId('native-prepare').textContent).toBe('Erneut versuchen');

    fireEvent.click(screen.getByTestId('native-prepare'));
    await waitFor(() => expect(ipc.nativePrepare).toHaveBeenCalledTimes(2));
  });
});

describe('NativePanel – Einzel-Dienststeuerung', () => {
  it('zeigt nur die möglichen Aktionen je Dienst', async () => {
    render(<NativePanel />);
    await screen.findByTestId('native-service-controls');

    // postgres: Start/Restart/Stop möglich.
    expect((screen.getByTestId('service-start-postgres') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('service-restart-postgres') as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId('service-stop-postgres') as HTMLButtonElement).disabled).toBe(false);

    // api: kein Einzelstart (Env/Tokens kommen aus dem Stack-Start).
    expect((screen.getByTestId('service-start-api') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('service-restart-api') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('service-stop-api') as HTMLButtonElement).disabled).toBe(false);
  });

  it('fragt vor stop/restart nach, führt aus und aktualisiert den Status', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<NativePanel />);
    await screen.findByTestId('native-service-controls');
    const statusCalls = ipc.nativeStatus.mock.calls.length;

    fireEvent.click(screen.getByTestId('service-restart-postgres'));

    await waitFor(() =>
      expect(ipc.nativeServiceAction).toHaveBeenCalledWith('postgres', 'restart'),
    );
    expect(window.confirm).toHaveBeenCalledTimes(1);
    const result = await screen.findByTestId('service-result-postgres');
    expect(result.textContent).toContain('neu gestartet');
    await waitFor(() =>
      expect(ipc.nativeStatus.mock.calls.length).toBeGreaterThan(statusCalls),
    );
  });

  it('startet ohne Rückfrage', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<NativePanel />);
    await screen.findByTestId('native-service-controls');

    fireEvent.click(screen.getByTestId('service-start-postgres'));
    await waitFor(() =>
      expect(ipc.nativeServiceAction).toHaveBeenCalledWith('postgres', 'start'),
    );
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('zeigt den Backend-Fehler "nicht unterstützt" an', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    ipc.nativeServiceAction.mockRejectedValueOnce(
      new Error('Dienststeuerung für \'caddy\' wird nicht unterstützt.'),
    );
    render(<NativePanel />);
    await screen.findByTestId('native-service-controls');

    fireEvent.click(screen.getByTestId('service-stop-postgres'));
    const result = await screen.findByTestId('service-result-postgres');
    expect(result.getAttribute('data-state')).toBe('error');
    expect(result.textContent).toContain('nicht unterstützt');
  });
});
