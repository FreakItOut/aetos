// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import packageInfo from '../package.json';

const ipc = vi.hoisted(() => ({
  checkUpdate: vi.fn(),
  getMode: vi.fn(),
  stackStatus: vi.fn(),
  nativeStatus: vi.fn(),
  applyUpdate: vi.fn(),
  rollbackUpdate: vi.fn(),
  subscribeEvent: vi.fn((_event: string, _handler: (payload: unknown) => void) => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { UpdatesPage } from '../src/pages/UpdatesPage';

beforeEach(() => {
  ipc.checkUpdate.mockResolvedValue({
    current: '0.1.0',
    available: true,
    version: '0.4.0',
    notes: 'Sicherheitsfixes',
    signed: true,
    verified: true,
  });
  ipc.applyUpdate.mockResolvedValue(undefined);
  ipc.rollbackUpdate.mockResolvedValue(undefined);
  ipc.getMode.mockResolvedValue('local');
  ipc.stackStatus.mockResolvedValue([{ name: 'api', state: 'running', health: 'healthy' }]);
  ipc.nativeStatus.mockResolvedValue({
    running: true,
    services: [{ name: 'api', state: 'running', health: 'healthy', pid: 1 }],
  });
});

describe('UpdatesPage', () => {
  it('zeigt aktuellen Stand und verfügbares Update', async () => {
    render(<UpdatesPage />);
    expect(screen.getByTestId('update-status').textContent).toContain(packageInfo.version);
    fireEvent.click(screen.getByTestId('update-check'));

    await waitFor(() => expect(ipc.checkUpdate).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('update-status').textContent).toContain('0.4.0'));
    expect(screen.getByText('Sicherheitsfixes')).toBeTruthy();
    expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(false);
  });

  it('meldet "aktuell", wenn kein Update verfügbar ist', async () => {
    ipc.checkUpdate.mockResolvedValue({ current: '0.1.0', available: false, signed: true, verified: true });
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));
    await waitFor(() => expect(screen.getByText('Dein Server ist aktuell.')).toBeTruthy());
    expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('installiert erst nach Check, zeigt Fortschritt und kann zurückrollen', async () => {
    let progressHandler: ((payload: unknown) => void) | null = null;
    ipc.subscribeEvent.mockImplementation((event: string, handler: (payload: unknown) => void) => {
      if (event === 'update:progress') progressHandler = handler;
      return () => undefined;
    });
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));
    await waitFor(() =>
      expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(false),
    );

    fireEvent.click(screen.getByTestId('update-apply'));
    const confirm = await screen.findByTestId('update-confirm');
    expect(ipc.applyUpdate).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(ipc.applyUpdate).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('update-health').textContent).toContain('gesund'));
    act(() => progressHandler?.({ step: 'download', message: 'Lade Update', percent: 55 }));
    expect(screen.getByText('Lade Update')).toBeTruthy();

    fireEvent.click(screen.getByTestId('update-rollback'));
    const rollbackConfirm = await screen.findByTestId('update-rollback-confirm');
    expect(ipc.rollbackUpdate).not.toHaveBeenCalled();
    fireEvent.click(rollbackConfirm);
    await waitFor(() => expect(ipc.rollbackUpdate).toHaveBeenCalledTimes(1));
  });

  it('blockiert die Installation bei fehlender/ungültiger Signatur', async () => {
    ipc.checkUpdate.mockResolvedValue({
      current: '0.1.0',
      available: true,
      version: '0.4.0',
      signed: false,
      verified: false,
    });
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));

    await waitFor(() =>
      expect(screen.getByTestId('update-signature').textContent).toBe('Signatur fehlt/ungültig'),
    );
    expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Installieren ist blockiert/)).toBeTruthy();
    expect(ipc.applyUpdate).not.toHaveBeenCalled();
  });

  it('kennzeichnet unsignierte Dev-Updates (gelb), wenn verifiziert erlaubt', async () => {
    ipc.checkUpdate.mockResolvedValue({
      current: '0.1.0',
      available: true,
      version: '0.4.0',
      signed: false,
      verified: true,
      unsignedAllowed: true,
    });
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));

    await waitFor(() =>
      expect(screen.getByTestId('update-signature').textContent).toBe('Unsigniert erlaubt (Dev)'),
    );
    expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(false);
  });

  it('blockiert unsignierte Updates ohne Freigabe', async () => {
    ipc.checkUpdate.mockResolvedValue({
      current: '0.1.0',
      available: true,
      version: '0.4.0',
      signed: false,
      verified: true,
      unsignedAllowed: false,
    });
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));

    await waitFor(() =>
      expect(screen.getByTestId('update-signature').textContent).toBe('Signatur fehlt/ungültig'),
    );
    expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('zeigt im Native-Modus Updates freigeschaltet mit Hinweis', async () => {
    ipc.getMode.mockResolvedValue('native');
    render(<UpdatesPage />);

    await waitFor(() =>
      expect(screen.getByText(/Native-Update: erstellt ein Backup/)).toBeTruthy(),
    );
    expect((screen.getByTestId('update-check') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('update-check'));
    await waitFor(() => expect(ipc.checkUpdate).toHaveBeenCalled());
    await waitFor(() =>
      expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByText(/nicht verfügbar/)).toBeNull();
  });

  it('zeigt Fehler mit Rollback-Hinweis', async () => {
    ipc.applyUpdate.mockRejectedValueOnce(new Error('Download fehlgeschlagen'));
    render(<UpdatesPage />);
    fireEvent.click(screen.getByTestId('update-check'));
    await waitFor(() =>
      expect((screen.getByTestId('update-apply') as HTMLButtonElement).disabled).toBe(false),
    );
    fireEvent.click(screen.getByTestId('update-apply'));
    fireEvent.click(await screen.findByTestId('update-confirm'));

    await waitFor(() => expect(screen.getByText(/Download fehlgeschlagen/)).toBeTruthy());
    expect(screen.getByText(/zurückrollen/)).toBeTruthy();
  });
});
