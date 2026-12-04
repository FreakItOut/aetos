// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { DRAFT_KEY_PREFIX } from '../src/chat/drafts';
import {
  readPreferences,
  resetPreferencesCache,
} from '../src/lib/preferences';

const mocks = vi.hoisted(() => ({
  updateDisplayName: vi.fn(),
  reloadProfile: vi.fn(),
}));

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    profile: {
      user: {
        id: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        createdAt: '2026-01-01T10:00:00.000Z',
      },
      email: null,
      totpEnabled: false,
      passkeyCount: 0,
    },
    reloadProfile: mocks.reloadProfile,
  }),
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
    sessions: vi.fn().mockResolvedValue([]),
    devices: vi.fn().mockResolvedValue([]),
    passkeys: vi.fn().mockResolvedValue([]),
    updateDisplayName: mocks.updateDisplayName,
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
import { DataSettingsCard } from '../src/components/FunctionSettings';

function renderSettings(): void {
  render(
    <MemoryRouter>
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  mocks.updateDisplayName.mockReset();
  mocks.reloadProfile.mockReset();
  mocks.updateDisplayName.mockResolvedValue({
    id: 'u1',
    handle: 'alice',
    displayName: 'Neue Alice',
    createdAt: '2026-01-01T10:00:00.000Z',
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPreferencesCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Konto', () => {
  it('speichert den Anzeigenamen über PATCH /me und lädt das Profil neu', async () => {
    renderSettings();
    const input = screen.getByTestId('account-display-name') as HTMLInputElement;
    expect(input.value).toBe('Alice');

    fireEvent.change(input, { target: { value: '  Neue Alice  ' } });
    fireEvent.click(screen.getByTestId('account-save'));

    await waitFor(() =>
      expect(mocks.updateDisplayName).toHaveBeenCalledWith('Neue Alice'),
    );
    await waitFor(() => expect(mocks.reloadProfile).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('account-save-notice').textContent).toContain(
      'Anzeigename gespeichert',
    );
  });
});

describe('Anruf-Geräte', () => {
  it('persistiert die Mikrofonauswahl', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: vi.fn(async () => [
          { kind: 'audioinput', deviceId: 'mic-1', label: 'Mikrofon 1' },
          { kind: 'audioinput', deviceId: 'mic-2', label: 'Mikrofon 2' },
          { kind: 'audiooutput', deviceId: 'spk-1', label: 'Lautsprecher' },
        ]),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    renderSettings();
    fireEvent.click(screen.getByTestId('settings-nav-calls'));
    await waitFor(() =>
      expect(
        (screen.getByTestId('call-mic-device') as HTMLSelectElement).options.length,
      ).toBeGreaterThan(1),
    );

    fireEvent.change(screen.getByTestId('call-mic-device'), {
      target: { value: 'mic-1' },
    });
    expect(readPreferences().calls.micDeviceId).toBe('mic-1');
    expect(readPreferences().calls.speakerDeviceId).toBeNull();
  });
});

describe('Daten', () => {
  it('löscht Entwürfe und leert Service-Worker-Caches mit Reload', async () => {
    localStorage.setItem(`${DRAFT_KEY_PREFIX}c1`, 'Entwurf');
    const deleted: string[] = [];
    vi.stubGlobal('caches', {
      keys: vi.fn(async () => ['nexus-v1', 'nexus-v2']),
      delete: vi.fn(async (key: string) => {
        deleted.push(key);
        return true;
      }),
    });
    const reload = vi.fn();
    render(
      <I18nProvider>
        <DataSettingsCard reload={reload} />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByTestId('settings-clear-drafts'));
    expect(localStorage.getItem(`${DRAFT_KEY_PREFIX}c1`)).toBeNull();
    expect(screen.getByTestId('settings-clear-drafts')).toBeTruthy();

    fireEvent.click(screen.getByTestId('settings-clear-cache'));
    await waitFor(() => expect(deleted).toEqual(['nexus-v1', 'nexus-v2']));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });
});
