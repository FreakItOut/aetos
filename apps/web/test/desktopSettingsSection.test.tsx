// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';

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
    sessions: vi.fn().mockResolvedValue([]),
    devices: vi.fn().mockResolvedValue([]),
    passkeys: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../src/components/NotificationSettings', () => ({
  NotificationSettings: () => null,
}));
vi.mock('../src/components/ServerSettings', () => ({ ServerSettings: () => null }));
vi.mock('../src/notifications/PushSettings', () => ({ PushSettings: () => null }));
vi.mock('../src/e2ee/KeyBackupActions', () => ({ KeyBackupActions: () => null }));
vi.mock('../src/e2ee/ResetE2EEAction', () => ({ ResetE2EEAction: () => null }));

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { SettingsPage } from '../src/pages/Settings';

function renderSettings(): void {
  render(
    <MemoryRouter>
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    </MemoryRouter>,
  );
}

function setTauriRuntime(enabled: boolean): void {
  if (enabled) {
    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {};
  } else {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  }
}

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === 'get_desktop_capabilities') return { autostart: true };
    if (command === 'get_desktop_settings') {
      return { closeToTray: true, startMinimized: false };
    }
    if (command === 'get_client_autostart') return false;
    return undefined;
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  setTauriRuntime(false);
  vi.restoreAllMocks();
});

describe('Desktop-Sektion in den Einstellungen', () => {
  it('ist in der Tauri-App sichtbar und öffnet die Schalter', async () => {
    setTauriRuntime(true);
    renderSettings();

    const nav = screen.getByTestId('settings-nav-desktop');
    fireEvent.click(nav);

    expect(screen.getByTestId('settings-section-desktop').hasAttribute('hidden')).toBe(false);
    const switchElement = await screen.findByTestId('desktop-close-to-tray');
    expect(switchElement.getAttribute('aria-checked')).toBe('true');

    const options = Array.from(
      screen.getByTestId('settings-section-select').querySelectorAll('option'),
    ).map((option) => option.value);
    expect(options).toContain('desktop');
  });

  it('bleibt im Browser ausgeblendet', async () => {
    setTauriRuntime(false);
    renderSettings();

    expect(screen.queryByTestId('settings-nav-desktop')).toBeNull();
    expect(screen.queryByTestId('settings-section-desktop')).toBeNull();

    const options = Array.from(
      screen.getByTestId('settings-section-select').querySelectorAll('option'),
    ).map((option) => option.value);
    expect(options).not.toContain('desktop');
    await waitFor(() => expect(invoke).not.toHaveBeenCalled());
  });
});
