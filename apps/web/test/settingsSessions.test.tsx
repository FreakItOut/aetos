// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { SessionInfo } from '@nexus/protocol';

const mocks = vi.hoisted(() => ({
  sessions: vi.fn(),
  devices: vi.fn(),
  passkeys: vi.fn(),
  revokeOtherSessions: vi.fn(),
}));

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ profile: null, reloadProfile: vi.fn() }),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({
    status: 'ready',
    fingerprint: 'fp',
    lock: vi.fn(),
    resetLocalData: vi.fn(),
  }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    sessions: mocks.sessions,
    devices: mocks.devices,
    passkeys: mocks.passkeys,
    revokeOtherSessions: mocks.revokeOtherSessions,
  },
}));

vi.mock('../src/components/NotificationSettings', () => ({
  NotificationSettings: () => null,
}));
vi.mock('../src/components/ServerSettings', () => ({ ServerSettings: () => null }));
vi.mock('../src/notifications/PushSettings', () => ({ PushSettings: () => null }));
vi.mock('../src/e2ee/KeyBackupActions', () => ({ KeyBackupActions: () => null }));
vi.mock('../src/e2ee/ResetE2EEAction', () => ({ ResetE2EEAction: () => null }));

import { SettingsPage } from '../src/pages/Settings';

const NOW = '2026-12-04T12:00:00.000Z';

function session(id: string, deviceName: string, current: boolean): SessionInfo {
  return {
    id,
    deviceId: null,
    deviceName,
    platform: 'web',
    userAgent: null,
    createdAt: NOW,
    lastUsedAt: NOW,
    expiresAt: NOW,
    current,
  };
}

const CURRENT = session('11111111-1111-4111-8111-111111111111', 'Dieses Gerät', true);
const OTHER = session('22222222-2222-4222-8222-222222222222', 'Altes Notebook', false);

let confirmSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  mocks.sessions.mockReset();
  mocks.devices.mockReset();
  mocks.passkeys.mockReset();
  mocks.revokeOtherSessions.mockReset();

  mocks.sessions.mockResolvedValue([CURRENT, OTHER]);
  mocks.devices.mockResolvedValue([]);
  mocks.passkeys.mockResolvedValue([]);
  mocks.revokeOtherSessions.mockResolvedValue({ revoked: 1 });

  confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  confirmSpy.mockRestore();
  vi.restoreAllMocks();
});

function renderSettings(): void {
  render(
    <MemoryRouter>
      <SettingsPage />
    </MemoryRouter>,
  );
}

describe('Einstellungen – alle anderen Sitzungen abmelden', () => {
  it('bestätigt mit Anzahl, ruft die API auf und lädt die Liste neu', async () => {
    renderSettings();
    await screen.findByText('Altes Notebook');

    fireEvent.click(screen.getByTestId('sessions-revoke-others'));

    await waitFor(() => expect(mocks.revokeOtherSessions).toHaveBeenCalledTimes(1));
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(String(confirmSpy.mock.calls[0]?.[0])).toContain('(1)');
    await waitFor(() => expect(mocks.sessions).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByTestId('settings-notice').textContent).toContain(
        '1 weitere Sitzung wurde abgemeldet',
      ),
    );
  });

  it('macht ohne Bestätigung nichts', async () => {
    confirmSpy.mockReturnValue(false);
    renderSettings();
    await screen.findByText('Altes Notebook');

    fireEvent.click(screen.getByTestId('sessions-revoke-others'));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(mocks.revokeOtherSessions).not.toHaveBeenCalled();
    expect(mocks.sessions).toHaveBeenCalledTimes(1);
  });

  it('deaktiviert den Button, wenn nur die aktuelle Sitzung aktiv ist', async () => {
    mocks.sessions.mockResolvedValue([CURRENT]);
    renderSettings();
    await screen.findByText('Dieses Gerät');

    expect(
      (screen.getByTestId('sessions-revoke-others') as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
