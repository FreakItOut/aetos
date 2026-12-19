// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

const plugins = vi.hoisted(() => ({ check: vi.fn(), relaunch: vi.fn(async () => undefined) }));

vi.mock('@tauri-apps/plugin-updater', () => ({ check: plugins.check }));
vi.mock('@tauri-apps/plugin-process', () => ({ relaunch: plugins.relaunch }));

import { AppUpdateCard } from '../src/components/AppUpdateCard';
import packageInfo from '../package.json';

function update(version = '9.9.9', body = 'Neue Funktionen') {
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

beforeEach(() => {
  plugins.check.mockReset();
  plugins.relaunch.mockReset();
  plugins.relaunch.mockResolvedValue(undefined);
});

describe('AppUpdateCard', () => {
  it('zeigt die App-Version und "Aktuell" ohne Update', async () => {
    plugins.check.mockResolvedValueOnce(null);
    render(<AppUpdateCard />);
    expect(screen.getByTestId('app-update-version').textContent).toBe(packageInfo.version);

    fireEvent.click(screen.getByTestId('app-update-check'));
    await waitFor(() => expect(screen.getByText(/Aktuell — kein App-Update verfügbar/)).toBeTruthy());
    expect(screen.queryByTestId('app-update-install')).toBeNull();
  });

  it('zeigt verfügbares Update mit Notizen und installiert nach Bestätigung', async () => {
    const next = update();
    plugins.check.mockResolvedValueOnce(next);
    render(<AppUpdateCard />);

    fireEvent.click(screen.getByTestId('app-update-check'));
    await waitFor(() => expect(screen.getByText('9.9.9')).toBeTruthy());
    expect(screen.getByText('Neue Funktionen')).toBeTruthy();

    fireEvent.click(screen.getByTestId('app-update-install'));
    expect(screen.getByText(/App wird geschlossen und neu gestartet/)).toBeTruthy();
    fireEvent.click(screen.getByTestId('app-update-confirm'));

    await waitFor(() => expect(next.downloadAndInstall).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(plugins.relaunch).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Update installiert. Die App startet neu/)).toBeTruthy();
  });

  it('bricht ohne Aufruf ab', async () => {
    const next = update();
    plugins.check.mockResolvedValueOnce(next);
    render(<AppUpdateCard />);
    fireEvent.click(screen.getByTestId('app-update-check'));
    await screen.findByTestId('app-update-install');

    fireEvent.click(screen.getByTestId('app-update-install'));
    fireEvent.click(screen.getByText('Abbrechen'));

    expect(next.downloadAndInstall).not.toHaveBeenCalled();
    expect(plugins.relaunch).not.toHaveBeenCalled();
  });

  it('zeigt bei fehlendem Updater eine klare Meldung', async () => {
    plugins.check.mockRejectedValueOnce(new Error('Updater nicht verfügbar'));
    render(<AppUpdateCard />);
    fireEvent.click(screen.getByTestId('app-update-check'));

    await waitFor(() =>
      expect(screen.getByText(/App-Updates nur in der installierten Version/)).toBeTruthy(),
    );
    expect(screen.getByText(/Updater nicht verfügbar/)).toBeTruthy();
  });

  it('kumuliert den Download-Fortschritt über mehrere Progress-Events', async () => {
    let releaseFinished!: () => void;
    const finishedGate = new Promise<void>((resolve) => {
      releaseFinished = resolve;
    });
    const next = {
      version: '9.9.9',
      body: '',
      downloadAndInstall: vi.fn(async (onEvent?: (event: unknown) => void) => {
        onEvent?.({ event: 'Started', data: { contentLength: 200 } });
        onEvent?.({ event: 'Progress', data: { chunkLength: 60 } });
        onEvent?.({ event: 'Progress', data: { chunkLength: 60 } });
        await finishedGate;
        onEvent?.({ event: 'Finished' });
      }),
    };
    plugins.check.mockResolvedValueOnce(next);
    render(<AppUpdateCard />);

    fireEvent.click(screen.getByTestId('app-update-check'));
    await screen.findByTestId('app-update-install');
    fireEvent.click(screen.getByTestId('app-update-install'));
    fireEvent.click(screen.getByTestId('app-update-confirm'));

    await waitFor(() =>
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60'),
    );

    await act(async () => {
      releaseFinished();
      await finishedGate;
    });
    await waitFor(() => expect(plugins.relaunch).toHaveBeenCalledTimes(1));
  });

  it('deaktiviert die manuelle Suche während der Bestätigung und lässt den Dialog stabil', async () => {
    const next = update();
    plugins.check.mockResolvedValueOnce(next);
    render(<AppUpdateCard />);

    fireEvent.click(screen.getByTestId('app-update-check'));
    await screen.findByTestId('app-update-install');
    fireEvent.click(screen.getByTestId('app-update-install'));

    const checkButton = screen.getByTestId('app-update-check') as HTMLButtonElement;
    expect(checkButton.disabled).toBe(true);
    fireEvent.click(checkButton);

    expect(plugins.check).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('app-update-confirm')).toBeTruthy();
    expect(screen.getByText(/App wird geschlossen und neu gestartet/)).toBeTruthy();

    fireEvent.click(screen.getByText('Abbrechen'));
    expect(screen.queryByText(/App wird geschlossen und neu gestartet/)).toBeNull();
    expect((screen.getByTestId('app-update-check') as HTMLButtonElement).disabled).toBe(false);
    expect(next.downloadAndInstall).not.toHaveBeenCalled();
  });
});
