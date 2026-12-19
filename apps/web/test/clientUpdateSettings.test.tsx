// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import packageInfo from '../package.json';

const plugins = vi.hoisted(() => ({
  getVersion: vi.fn(),
  check: vi.fn(),
  relaunch: vi.fn(async () => undefined),
}));

const desktop = vi.hoisted(() => ({ enabled: true }));

vi.mock('../src/lib/desktopSettings', () => ({
  isDesktopClient: () => desktop.enabled,
}));

vi.mock('@tauri-apps/api/app', () => ({ getVersion: plugins.getVersion }));
vi.mock('@tauri-apps/plugin-updater', () => ({ check: plugins.check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: plugins.relaunch }));

import { ClientUpdateSettings } from '../src/components/ClientUpdateSettings';

function update(version = '2.0.0', body = 'Neue Funktionen und Fehlerbehebungen') {
  return {
    version,
    body,
    downloadAndInstall: vi.fn(async (onEvent?: (event: unknown) => void) => {
      onEvent?.({ event: 'Started', data: { contentLength: 100 } });
      onEvent?.({ event: 'Progress', data: { chunkLength: 50 } });
      onEvent?.({ event: 'Finished' });
    }),
  };
}

function renderComponent(): void {
  render(
    <I18nProvider>
      <ClientUpdateSettings />
    </I18nProvider>,
  );
}

beforeEach(() => {
  desktop.enabled = true;
  plugins.getVersion.mockReset();
  plugins.check.mockReset();
  plugins.relaunch.mockReset();
  plugins.getVersion.mockResolvedValue('1.5.0');
  plugins.relaunch.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ClientUpdateSettings – Sichtbarkeit und Version', () => {
  it('rendert im Browser (nicht Tauri) nichts und ruft keine Plugins auf', async () => {
    desktop.enabled = false;
    renderComponent();

    expect(screen.queryByTestId('client-update')).toBeNull();
    await Promise.resolve();
    expect(plugins.getVersion).not.toHaveBeenCalled();
    expect(plugins.check).not.toHaveBeenCalled();
  });

  it('zeigt die App-Version aus Tauri an', async () => {
    renderComponent();

    await waitFor(() => expect(screen.getByTestId('client-update-version').textContent).toBe('1.5.0'));
    expect(plugins.getVersion).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('client-update-check').textContent).toContain('Nach Updates suchen');
  });

  it('fällt bei fehlgeschlagenem getVersion auf die Build-Version zurück', async () => {
    plugins.getVersion.mockRejectedValueOnce(new Error('Command fehlt'));
    renderComponent();

    await waitFor(() => expect(plugins.getVersion).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('client-update-version').textContent).toBe(packageInfo.version);
  });
});

describe('ClientUpdateSettings – Suche', () => {
  it('zeigt den Checking-Zustand und danach „Aktuell“ ohne Update', async () => {
    let resolveCheck!: (value: null) => void;
    const pending = new Promise<null>((resolve) => {
      resolveCheck = resolve;
    });
    plugins.check.mockReturnValueOnce(pending);
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));
    expect(screen.getByTestId('client-update-checking')).toBeTruthy();
    expect(screen.getByTestId('client-update-check').getAttribute('aria-busy')).toBe('true');

    act(() => {
      resolveCheck(null);
    });

    await waitFor(() =>
      expect(screen.getByText('Aktuell – kein Update verfügbar.')).toBeTruthy(),
    );
    expect(screen.queryByTestId('client-update-install')).toBeNull();
    expect(screen.queryByTestId('client-update-notes')).toBeNull();
    expect(plugins.check).toHaveBeenCalledTimes(1);
  });

  it('zeigt ein gefundenes Update mit Version, Notizen und Installationsbutton', async () => {
    plugins.check.mockResolvedValueOnce(update('2.0.0', 'Neue Funktionen'));
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));

    await waitFor(() =>
      expect(screen.getByTestId('client-update-available-version').textContent).toBe('2.0.0'),
    );
    expect(screen.getByTestId('client-update-notes').textContent).toBe('Neue Funktionen');
    expect(screen.getByTestId('client-update-install').textContent).toContain(
      'Installieren & neu starten',
    );
    expect(plugins.check).toHaveBeenCalledTimes(1);
  });

  it('zeigt bei fehlgeschlagener Prüfung eine freundliche Fehlermeldung', async () => {
    plugins.check.mockRejectedValueOnce(new Error('Feed nicht erreichbar'));
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));

    await waitFor(() => {
      const error = screen.getByTestId('client-update-error');
      expect(error.textContent).toContain('Update-Prüfung fehlgeschlagen');
      expect(error.textContent).toContain('Feed nicht erreichbar');
    });
    expect(screen.queryByTestId('client-update-install')).toBeNull();
  });
});

describe('ClientUpdateSettings – Bestätigung und Installation', () => {
  it('bricht die Bestätigung ab, ohne zu installieren oder neu zu starten', async () => {
    const next = update();
    plugins.check.mockResolvedValueOnce(next);
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));
    await screen.findByTestId('client-update-install');
    fireEvent.click(screen.getByTestId('client-update-install'));

    expect(screen.getByTestId('client-update-confirm-box').textContent).toContain(
      'App wird geschlossen und neu gestartet',
    );
    expect(screen.getByTestId('client-update-confirm')).toBeTruthy();
    expect(screen.getByTestId('client-update-cancel')).toBeTruthy();

    fireEvent.click(screen.getByTestId('client-update-cancel'));

    expect(screen.queryByTestId('client-update-confirm-box')).toBeNull();
    expect(screen.getByTestId('client-update-install')).toBeTruthy();
    expect(next.downloadAndInstall).not.toHaveBeenCalled();
    expect(plugins.relaunch).not.toHaveBeenCalled();
  });

  it('zeigt Fortschritt, installiert erst nach Bestätigung und startet danach neu', async () => {
    let releaseInstall!: () => void;
    const installGate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const next = {
      version: '2.0.0',
      body: 'Neue Funktionen',
      downloadAndInstall: vi.fn(async (onEvent?: (event: unknown) => void) => {
        onEvent?.({ event: 'Started', data: { contentLength: 100 } });
        onEvent?.({ event: 'Progress', data: { chunkLength: 50 } });
        await installGate;
        onEvent?.({ event: 'Finished' });
      }),
    };
    plugins.check.mockResolvedValueOnce(next);
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));
    await screen.findByTestId('client-update-install');
    fireEvent.click(screen.getByTestId('client-update-install'));
    fireEvent.click(screen.getByTestId('client-update-confirm'));

    await waitFor(() => {
      const bar = screen.getByRole('progressbar');
      expect(bar.getAttribute('aria-valuenow')).toBe('50');
      expect(screen.getByTestId('client-update-progress').textContent).toContain('50 %');
      expect(screen.getByTestId('client-update-progress').textContent).toContain(
        'Update wird heruntergeladen',
      );
    });
    expect(next.downloadAndInstall).toHaveBeenCalledTimes(1);
    expect(plugins.relaunch).not.toHaveBeenCalled();

    await act(async () => {
      releaseInstall();
      await installGate;
    });

    await waitFor(() => expect(plugins.relaunch).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId('client-update-done').textContent).toContain(
        'Update installiert. Die App startet neu.',
      ),
    );
    expect(next.downloadAndInstall.mock.invocationCallOrder[0]).toBeLessThan(
      plugins.relaunch.mock.invocationCallOrder[0]!,
    );
  });

  it('zeigt bei fehlgeschlagener Installation eine verständliche Meldung mit Hinweis', async () => {
    const next = update();
    next.downloadAndInstall.mockRejectedValueOnce(new Error('Signatur ungültig'));
    plugins.check.mockResolvedValueOnce(next);
    renderComponent();

    fireEvent.click(screen.getByTestId('client-update-check'));
    await screen.findByTestId('client-update-install');
    fireEvent.click(screen.getByTestId('client-update-install'));
    fireEvent.click(screen.getByTestId('client-update-confirm'));

    await waitFor(() => {
      const error = screen.getByTestId('client-update-error');
      expect(error.textContent).toContain('Update-Installation fehlgeschlagen');
      expect(error.textContent).toContain('Release-Seite');
      expect(error.textContent).toContain('Signatur ungültig');
    });
    expect(plugins.relaunch).not.toHaveBeenCalled();
  });
});
