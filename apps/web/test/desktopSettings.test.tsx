// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import {
  DEFAULT_DESKTOP_SETTINGS,
  normalizeDesktopSettings,
  type DesktopSettings as DesktopSettingsValue,
} from '../src/lib/desktopSettings';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { DesktopSettings } from '../src/components/DesktopSettings';

type InvokeArgs = Record<string, unknown> | undefined;

let storedSettings: DesktopSettingsValue;
let storedAutostart: boolean;

function renderDesktopSettings(): void {
  render(
    <I18nProvider>
      <DesktopSettings />
    </I18nProvider>,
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
  storedSettings = { ...DEFAULT_DESKTOP_SETTINGS };
  storedAutostart = false;
  setTauriRuntime(true);

  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: InvokeArgs) => {
    switch (command) {
      case 'get_desktop_capabilities':
        return { autostart: true };
      case 'get_desktop_settings':
        return storedSettings;
      case 'get_client_autostart':
        return storedAutostart;
      case 'set_desktop_settings':
        storedSettings = normalizeDesktopSettings(args?.settings);
        return storedSettings;
      case 'set_client_autostart':
        storedAutostart = Boolean(args?.enabled);
        return storedAutostart;
      default:
        throw new Error(`Unerwarteter Command: ${command}`);
    }
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  setTauriRuntime(false);
  vi.restoreAllMocks();
});

describe('Desktop-Einstellungen', () => {
  it('ist im Browser vollständig ausgeblendet und ruft nichts auf', () => {
    setTauriRuntime(false);
    renderDesktopSettings();

    expect(screen.queryByTestId('desktop-settings')).toBeNull();
    expect(screen.queryByTestId('desktop-autostart')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('lädt Einstellungen und Autostart in der Desktop-App', async () => {
    renderDesktopSettings();

    const autostart = await screen.findByTestId('desktop-autostart');
    expect(autostart.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByTestId('desktop-close-to-tray').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('desktop-start-minimized').getAttribute('aria-checked')).toBe(
      'false',
    );

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('get_desktop_settings', undefined);
      expect(invoke).toHaveBeenCalledWith('get_client_autostart', undefined);
      expect(invoke).toHaveBeenCalledWith('get_desktop_capabilities', undefined);
    });
  });

  it('blendet den Autostart-Schalter auf Nicht-Windows aus', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_desktop_capabilities') return { autostart: false };
      if (command === 'get_desktop_settings') return storedSettings;
      if (command === 'get_client_autostart') return false;
      throw new Error(`Unerwarteter Command: ${command}`);
    });

    renderDesktopSettings();

    await screen.findByTestId('desktop-close-to-tray');
    expect(screen.queryByTestId('desktop-autostart')).toBeNull();
  });

  it('speichert „Beim Schließen in den Tray" über den Tauri-Command', async () => {
    renderDesktopSettings();

    const closeToTray = await screen.findByTestId('desktop-close-to-tray');
    fireEvent.click(closeToTray);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('set_desktop_settings', {
        settings: { closeToTray: false, startMinimized: false },
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId('desktop-close-to-tray').getAttribute('aria-checked')).toBe(
        'false',
      );
    });
  });

  it('schaltet Autostart um und speichert minimiert über den Settings-Command', async () => {
    renderDesktopSettings();

    const autostart = await screen.findByTestId('desktop-autostart');
    fireEvent.click(autostart);

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('set_client_autostart', { enabled: true });
    });
    await waitFor(() => {
      expect(screen.getByTestId('desktop-autostart').getAttribute('aria-checked')).toBe('true');
    });

    fireEvent.click(screen.getByTestId('desktop-start-minimized'));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('set_desktop_settings', {
        settings: { closeToTray: true, startMinimized: true },
      });
    });
    expect(screen.getByTestId('desktop-start-minimized').getAttribute('aria-checked')).toBe('true');
  });

  it('zeigt Fehler und lässt den Schalter unverändert', async () => {
    invoke.mockImplementation(async (command: string) => {
      if (command === 'get_desktop_settings') return storedSettings;
      if (command === 'get_client_autostart') return false;
      if (command === 'set_client_autostart') throw new Error('Registry gesperrt');
      throw new Error(`Unerwarteter Command: ${command}`);
    });

    renderDesktopSettings();
    fireEvent.click(await screen.findByTestId('desktop-autostart'));

    await waitFor(() => {
      expect(screen.getByTestId('desktop-settings-error').textContent).toContain(
        'Registry gesperrt',
      );
    });
    expect(screen.getByTestId('desktop-autostart').getAttribute('aria-checked')).toBe('false');
  });

  it('normalisiert unbekannte Antworten auf die Defaults', () => {
    expect(normalizeDesktopSettings(null)).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(normalizeDesktopSettings({ closeToTray: false })).toEqual({
      closeToTray: false,
      startMinimized: false,
    });
  });
});
