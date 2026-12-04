// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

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
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { App } from '../src/App';
import { makeProbe } from './fixtures';

beforeEach(() => {
  ipc.probe.mockResolvedValue(makeProbe({ server: { ...makeProbe().server, configured: true, running: false } }));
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
  ipc.nativeAutostartStatus.mockResolvedValue({ supported: true, enabled: false, taskName: 'NexusServer' });
  ipc.nativeStart.mockResolvedValue({ warnings: [] });
  ipc.nativeStop.mockResolvedValue(undefined);
  ipc.nativeRestart.mockResolvedValue(undefined);
  ipc.stackStatus.mockResolvedValue([]);
  ipc.readLogs.mockResolvedValue('');
});

describe('App – Branding', () => {
  it('zeigt die Aetos-Control-Center-Wortmarke in der Sidebar', async () => {
    render(<App />);

    expect(await screen.findByText('Aetos')).toBeTruthy();
    expect(screen.getByText('Control Center')).toBeTruthy();
  });
});

describe('App – Native-Status', () => {
  it('zeigt im konfigurierten Native-Modus das Dashboard und "Server läuft"', async () => {
    render(<App />);

    expect(await screen.findByText('Server läuft')).toBeTruthy();
    expect(screen.getAllByText('Dashboard').length).toBeGreaterThan(0);
    expect(screen.queryByText('Voraussetzungen')).toBeNull();
  });

  it('zeigt den Assistenten nur, wenn der Server nicht konfiguriert ist', async () => {
    ipc.probe.mockResolvedValue(
      makeProbe({ server: { ...makeProbe().server, configured: false, running: false } }),
    );
    render(<App />);

    expect(await screen.findByText('Voraussetzungen')).toBeTruthy();
    expect(screen.getByText(/Schritt 0 von 5/)).toBeTruthy();
  });
});
