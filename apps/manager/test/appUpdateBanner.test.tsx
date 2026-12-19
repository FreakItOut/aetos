// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const plugins = vi.hoisted(() => ({
  check: vi.fn(),
  relaunch: vi.fn(async () => undefined),
}));

vi.mock('@tauri-apps/plugin-updater', () => ({ check: plugins.check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: plugins.relaunch }));

const ipc = vi.hoisted(() => ({
  probe: vi.fn(),
  getMode: vi.fn(),
  nativeProbe: vi.fn(),
  nativeStatus: vi.fn(),
  nativeLogs: vi.fn(),
  nativeAutostartStatus: vi.fn(),
  nativePrepare: vi.fn(),
  nativeStart: vi.fn(),
  nativeStop: vi.fn(),
  nativeRestart: vi.fn(),
  stackStatus: vi.fn(),
  readLogs: vi.fn(),
  serviceStatus: vi.fn(),
  getSettings: vi.fn(),
  firewallStatus: vi.fn(),
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
  openDataDir: vi.fn(),
  openDocs: vi.fn(),
  openRecoveryFolder: vi.fn(),
  recoveryKit: vi.fn(),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { App } from '../src/App';
import { AppUpdateBanner } from '../src/components/AppUpdateBanner';
import { AppUpdateCard } from '../src/components/AppUpdateCard';
import { AppUpdateProvider, useAppUpdate } from '../src/lib/appUpdate';
import { makeProbe } from './fixtures';

function ManualCheckHarness(): ReactNode {
  const { phase, error, checkForUpdate } = useAppUpdate();
  return (
    <div>
      <span data-testid="harness-phase">{phase}</span>
      <span data-testid="harness-error">{error ?? ''}</span>
      <button type="button" data-testid="harness-manual-check" onClick={() => void checkForUpdate()}>
        Manuell prüfen
      </button>
    </div>
  );
}

function update(version = '2.0.0', body = 'Neue Funktionen') {
  return {
    version,
    body,
    downloadAndInstall: vi.fn(async () => undefined),
  };
}

function setTauriMarker(present: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (present) target.__TAURI_INTERNALS__ = {};
  else delete target.__TAURI_INTERNALS__;
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  plugins.check.mockReset();
  plugins.relaunch.mockReset();
  plugins.relaunch.mockResolvedValue(undefined);
  setTauriMarker(false);

  ipc.probe.mockResolvedValue(
    makeProbe({ server: { ...makeProbe().server, configured: true, running: false } }),
  );
  ipc.getMode.mockResolvedValue('native');
  ipc.nativeProbe.mockResolvedValue({
    supported: true,
    binariesInstalled: true,
    running: true,
    ports: { http: 18080 },
    firewallActive: true,
  });
  ipc.nativePrepare.mockResolvedValue({ ok: true, components: [] });
  ipc.nativeStatus.mockResolvedValue({ running: true, services: [], firewallActive: true });
  ipc.nativeLogs.mockResolvedValue([]);
  ipc.nativeAutostartStatus.mockResolvedValue({
    supported: true,
    enabled: false,
    taskName: 'NexusServer',
  });
  ipc.nativeStart.mockResolvedValue({ warnings: [] });
  ipc.nativeStop.mockResolvedValue(undefined);
  ipc.nativeRestart.mockResolvedValue(undefined);
  ipc.stackStatus.mockResolvedValue([]);
  ipc.readLogs.mockResolvedValue('');
  ipc.serviceStatus.mockResolvedValue({
    supported: true,
    installed: false,
    state: 'notInstalled',
    name: 'AetosServer',
    displayName: 'Aetos Server',
    binary: 'aetos-server.exe',
    tasksActive: true,
    accountReady: true,
    logPath: 'service.log',
  });
  ipc.getSettings.mockResolvedValue({ registrationOpen: true });
  ipc.firewallStatus.mockResolvedValue({ supported: true, active: true, rules: [] });
  ipc.openDataDir.mockResolvedValue(undefined);
  ipc.openDocs.mockResolvedValue(undefined);
  ipc.openRecoveryFolder.mockResolvedValue(undefined);
  ipc.recoveryKit.mockResolvedValue({
    path: 'recovery-kit.txt',
    sizeBytes: 1,
    createdAt: '2026-12-06T12:00:00Z',
  });
});

afterEach(() => {
  cleanup();
  setTauriMarker(false);
  vi.restoreAllMocks();
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

describe('Stiller App-Update-Check beim Start', () => {
  it('zeigt bei verfügbarem Update das Banner und die Karte ohne zweiten check()-Aufruf', async () => {
    setTauriMarker(true);
    plugins.check.mockResolvedValueOnce(update());
    render(
      <AppUpdateProvider>
        <AppUpdateBanner onOpenDetails={vi.fn()} />
        <AppUpdateCard />
      </AppUpdateProvider>,
    );

    const banner = await screen.findByTestId('app-update-banner');
    expect(banner.getAttribute('role')).toBe('region');
    expect(banner.textContent).toContain('Update verfügbar:');
    expect(banner.textContent).toContain('2.0.0');

    await waitFor(() =>
      expect(screen.getByTestId('app-update-status').textContent).toContain(
        'Update verfügbar: 2.0.0',
      ),
    );
    expect(screen.getByTestId('app-update-install')).toBeTruthy();
    expect(plugins.check).toHaveBeenCalledTimes(1);
  });

  it('zeigt kein Banner, wenn kein Update verfügbar ist', async () => {
    setTauriMarker(true);
    plugins.check.mockResolvedValueOnce(null);
    render(<App />);

    expect(await screen.findByText('Aetos')).toBeTruthy();
    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('app-update-banner')).toBeNull();
  });

  it('überspringt den Check im Browser/Test ohne Tauri-API still', async () => {
    plugins.check.mockResolvedValueOnce(update());
    render(<App />);

    expect(await screen.findByText('Aetos')).toBeTruthy();
    await flushMicrotasks();
    expect(plugins.check).not.toHaveBeenCalled();
    expect(screen.queryByTestId('app-update-banner')).toBeNull();
  });

  it('behandelt Fehler beim Start-Check still (kein Banner, kein Alert)', async () => {
    setTauriMarker(true);
    plugins.check.mockRejectedValueOnce(new Error('Netzwerk nicht erreichbar'));
    render(
      <AppUpdateProvider>
        <AppUpdateBanner onOpenDetails={vi.fn()} />
        <AppUpdateCard />
      </AppUpdateProvider>,
    );

    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(1));
    await flushMicrotasks();

    expect(screen.queryByTestId('app-update-banner')).toBeNull();
    expect(screen.queryByText(/Netzwerk nicht erreichbar/)).toBeNull();
    expect(screen.queryByText(/App-Updates nur in der installierten Version/)).toBeNull();
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('manueller Check während stillem Start-Check zeigt Fehler aus eigenem Aufruf', async () => {
    setTauriMarker(true);
    let rejectSilent!: (reason: Error) => void;
    const silent = new Promise<null>((_resolve, reject) => {
      rejectSilent = reject;
    });
    plugins.check
      .mockImplementationOnce(() => silent)
      .mockRejectedValueOnce(new Error('Feed offline'));
    render(
      <AppUpdateProvider>
        <ManualCheckHarness />
      </AppUpdateProvider>,
    );

    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('harness-manual-check'));

    await act(async () => {
      rejectSilent(new Error('stiller Fehler'));
      await Promise.resolve();
    });

    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('harness-error').textContent).toContain('Feed offline'),
    );
    expect(screen.getByTestId('harness-error').textContent).toContain(
      'App-Updates nur in der installierten Version',
    );
    expect(screen.getByTestId('harness-phase').textContent).toBe('idle');
  });

  it('manueller Check während stillem Start-Check liefert das eigene Ergebnis', async () => {
    setTauriMarker(true);
    let resolveSilent!: (value: null) => void;
    const silent = new Promise<null>((resolve) => {
      resolveSilent = resolve;
    });
    plugins.check
      .mockImplementationOnce(() => silent)
      .mockResolvedValueOnce(update('3.0.0'));
    render(
      <AppUpdateProvider>
        <ManualCheckHarness />
      </AppUpdateProvider>,
    );

    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('harness-manual-check'));

    await act(async () => {
      resolveSilent(null);
      await Promise.resolve();
    });

    await waitFor(() => expect(plugins.check).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId('harness-phase').textContent).toBe('available'));
    expect(screen.getByTestId('harness-error').textContent).toBe('');
  });

  it('blendet das Banner über „Später“ aus', async () => {
    setTauriMarker(true);
    plugins.check.mockResolvedValueOnce(update());
    render(<App />);

    await screen.findByTestId('app-update-banner');
    fireEvent.click(screen.getByTestId('app-update-later'));
    expect(screen.queryByTestId('app-update-banner')).toBeNull();
  });

  it('führt „Details“ zur bestehenden Update-Karte in den Einstellungen und fokussiert sie', async () => {
    setTauriMarker(true);
    plugins.check.mockResolvedValueOnce(update());
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    render(<App />);

    await screen.findByTestId('app-update-banner');
    fireEvent.click(screen.getByTestId('app-update-details'));

    expect(await screen.findByRole('heading', { name: 'Einstellungen' })).toBeTruthy();
    const card = document.getElementById('app-update-card');
    expect(card).not.toBeNull();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(card);
    expect(card?.textContent).toContain('Update verfügbar: 2.0.0');
    expect(screen.getByTestId('app-update-install')).toBeTruthy();
    // Start-Check wurde durch Karte/Details nicht erneut ausgelöst.
    expect(plugins.check).toHaveBeenCalledTimes(1);
  });
});
