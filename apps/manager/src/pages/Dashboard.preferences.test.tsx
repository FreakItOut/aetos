// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  stackStatus: vi.fn(),
  readLogs: vi.fn(),
  nativeProbe: vi.fn(),
  pairing: vi.fn(),
  openExternal: vi.fn(),
  startStack: vi.fn(),
  stopStack: vi.fn(),
  restartStack: vi.fn(),
  subscribeEvent: vi.fn(() => () => undefined),
  systemHealth: vi.fn(),
  opsActionsStatus: vi.fn(),
  runOpsAction: vi.fn(),
  maintenanceReport: vi.fn(),
  storageReportText: vi.fn(),
}));

vi.mock('../lib/ipc', () => ipc);

import { Dashboard } from './Dashboard';
import {
  DEFAULT_PREFERENCES,
  PREFERENCES_STORAGE_KEY,
  PreferencesProvider,
} from '../lib/preferences';

beforeEach(() => {
  window.localStorage.clear();
  ipc.stackStatus.mockResolvedValue([{ name: 'api', state: 'running', health: 'healthy' }]);
  ipc.readLogs.mockResolvedValue('2026-12-04 07:00:00 INFO api ready');
  ipc.nativeProbe.mockResolvedValue({
    supported: true,
    binariesInstalled: true,
    running: false,
    ports: { http: 18080 },
  });
  ipc.pairing.mockResolvedValue({
    url: 'http://localhost',
    deepLink: 'nexus://connect?url=x',
    qrPngDataUrl: 'data:image/png;base64,AAAA',
  });
  ipc.systemHealth.mockResolvedValue(null);
  ipc.opsActionsStatus.mockResolvedValue([]);
  ipc.maintenanceReport.mockResolvedValue(null);
  ipc.storageReportText.mockResolvedValue(null);
});

describe('Dashboard – gespeicherte Einstellungen', () => {
  it('nutzt die Standard-Zeilenanzahl aus den Einstellungen', async () => {
    window.localStorage.setItem(
      PREFERENCES_STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_PREFERENCES, defaultLogLines: 500 }),
    );

    render(
      <PreferencesProvider>
        <Dashboard />
      </PreferencesProvider>,
    );

    await waitFor(() => expect(ipc.readLogs).toHaveBeenCalledWith('api', 500));
    const select = screen.getByTestId('logs-lines') as HTMLSelectElement;
    expect(select.value).toBe('500');
    expect(select.textContent).toContain('500 (Standard)');
  });
});
