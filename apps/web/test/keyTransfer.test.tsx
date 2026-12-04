// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  status: 'ready' as 'locked' | 'unlocking' | 'ready',
  createBackup: vi.fn(),
  restoreBackup: vi.fn(),
  createTransfer: vi.fn(),
  getTransfer: vi.fn(),
  deleteTransfer: vi.fn(),
  toDataURL: vi.fn(),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ status: mocks.status }),
}));

vi.mock('../src/lib/e2ee', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createKeyBackup: mocks.createBackup,
    restoreKeyBackup: mocks.restoreBackup,
  };
});

vi.mock('../src/lib/client', () => ({
  apiClient: {
    createKeyTransfer: mocks.createTransfer,
    getKeyTransfer: mocks.getTransfer,
    deleteKeyTransfer: mocks.deleteTransfer,
  },
}));

vi.mock('qrcode', () => ({ toDataURL: mocks.toDataURL }));

import { KeyTransfer } from '../src/e2ee/KeyTransfer';
import { buildTransferCode } from '../src/e2ee/transferCode';

const TRANSFER_ID = '11111111-1111-4111-8111-111111111111';
const SECRET = '0123456789abcdef0123456789abcdef';
const CODE = buildTransferCode(TRANSFER_ID, SECRET);
const EXPIRES_AT = '2026-12-04T12:10:00.000Z';
const BACKUP_TEXT = '{"format":"nexus-keybackup","ciphertext":"opaque"}';

beforeEach(() => {
  mocks.status = 'ready';
  mocks.createBackup.mockReset();
  mocks.restoreBackup.mockReset();
  mocks.createTransfer.mockReset();
  mocks.getTransfer.mockReset();
  mocks.deleteTransfer.mockReset();
  mocks.toDataURL.mockReset();

  mocks.createBackup.mockResolvedValue({ fileName: 'backup.json', text: BACKUP_TEXT });
  mocks.restoreBackup.mockResolvedValue({ imported: 2, skipped: 1 });
  mocks.createTransfer.mockResolvedValue({ id: TRANSFER_ID, expiresAt: EXPIRES_AT });
  mocks.getTransfer.mockResolvedValue({ payload: BACKUP_TEXT, expiresAt: EXPIRES_AT });
  mocks.deleteTransfer.mockResolvedValue(undefined);
  mocks.toDataURL.mockResolvedValue('data:image/png;base64,qr');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function startTransfer(): Promise<void> {
  fireEvent.click(screen.getByTestId('key-transfer-send'));
  await screen.findByTestId('key-transfer-qr');
}

describe('KeyTransfer – Senden', () => {
  it('erzeugt Backup + Transfer und zeigt QR, Code und Ablauf', async () => {
    render(<KeyTransfer />);
    await startTransfer();

    expect(mocks.createBackup).toHaveBeenCalledTimes(1);
    const secret = mocks.createBackup.mock.calls[0]?.[0] as string;
    expect(secret).toHaveLength(32);

    expect(mocks.createTransfer).toHaveBeenCalledWith(BACKUP_TEXT);
    const code = buildTransferCode(TRANSFER_ID, secret);
    expect(screen.getByTestId('key-transfer-code').textContent).toBe(code);
    expect((screen.getByTestId('key-transfer-qr') as HTMLImageElement).src).toBe(
      'data:image/png;base64,qr',
    );
    expect(mocks.toDataURL).toHaveBeenCalledWith(code, expect.anything());
    expect(screen.getByTestId('key-transfer-expires').textContent).toContain('10 Minuten');
  });

  it('Abbrechen löscht den offenen Transfer', async () => {
    render(<KeyTransfer />);
    await startTransfer();

    fireEvent.click(screen.getByTestId('key-transfer-cancel'));

    await waitFor(() => expect(mocks.deleteTransfer).toHaveBeenCalledWith(TRANSFER_ID));
    await waitFor(() => expect(screen.queryByTestId('key-transfer-qr')).toBeNull());
  });

  it('zeigt einen API-Fehler beim Anlegen verständlich', async () => {
    mocks.createTransfer.mockRejectedValueOnce(
      Object.assign(new Error('Zu viele offene Transfers'), { status: 409 }),
    );
    render(<KeyTransfer />);
    fireEvent.click(screen.getByTestId('key-transfer-send'));

    await waitFor(() =>
      expect(screen.getByTestId('key-transfer-send-error').textContent).toContain(
        'maximal 3',
      ),
    );
    expect(screen.queryByTestId('key-transfer-qr')).toBeNull();
  });
});

describe('KeyTransfer – Empfangen', () => {
  it('holt den Transfer und spielt die Sicherung ein, Ergebnis + Neu laden', async () => {
    const reload = vi.fn();
    render(<KeyTransfer onReload={reload} />);
    fireEvent.change(screen.getByTestId('key-transfer-receive-code'), {
      target: { value: CODE },
    });
    fireEvent.click(screen.getByTestId('key-transfer-receive'));

    await waitFor(() =>
      expect(screen.getByTestId('key-transfer-result').textContent).toBe(
        '2 Einträge übernommen, 1 übersprungen',
      ),
    );
    expect(mocks.getTransfer).toHaveBeenCalledWith(TRANSFER_ID);
    expect(mocks.restoreBackup).toHaveBeenCalledWith(BACKUP_TEXT, SECRET);

    fireEvent.click(screen.getByTestId('key-transfer-reload'));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('meldet einen abgelaufenen/verbrauchten Code (404) verständlich', async () => {
    mocks.getTransfer.mockRejectedValueOnce(
      Object.assign(new Error('Not Found'), { status: 404 }),
    );
    render(<KeyTransfer />);
    fireEvent.change(screen.getByTestId('key-transfer-receive-code'), {
      target: { value: CODE },
    });
    fireEvent.click(screen.getByTestId('key-transfer-receive'));

    await waitFor(() =>
      expect(screen.getByTestId('key-transfer-receive-error').textContent).toContain(
        'abgelaufen oder wurde bereits verwendet',
      ),
    );
    expect(mocks.restoreBackup).not.toHaveBeenCalled();
  });

  it('ruft bei ungültigem Code keinen Endpunkt auf', async () => {
    render(<KeyTransfer />);
    fireEvent.change(screen.getByTestId('key-transfer-receive-code'), {
      target: { value: 'kein-gueltiger-code' },
    });
    fireEvent.click(screen.getByTestId('key-transfer-receive'));

    await waitFor(() =>
      expect(screen.getByTestId('key-transfer-receive-error').textContent).toContain(
        'ungültig',
      ),
    );
    expect(mocks.getTransfer).not.toHaveBeenCalled();
    expect(mocks.restoreBackup).not.toHaveBeenCalled();
  });

  it('meldet ein falsches Geheimnis als verbrauchten Code', async () => {
    mocks.restoreBackup.mockRejectedValueOnce(new Error('Passphrase falsch'));
    render(<KeyTransfer />);
    fireEvent.change(screen.getByTestId('key-transfer-receive-code'), {
      target: { value: CODE },
    });
    fireEvent.click(screen.getByTestId('key-transfer-receive'));

    await waitFor(() =>
      expect(screen.getByTestId('key-transfer-receive-error').textContent).toContain(
        'verbraucht',
      ),
    );
  });
});

describe('KeyTransfer – Voraussetzungen', () => {
  it('sperrt Senden/Empfangen, solange E2EE nicht entsperrt ist', () => {
    mocks.status = 'locked';
    render(<KeyTransfer />);

    expect((screen.getByTestId('key-transfer-send') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('key-transfer-receive') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/zuerst entsperrt\/eingerichtet/)).toBeTruthy();
    expect(screen.queryByTestId('key-transfer-scan')).toBeNull();
  });
});
