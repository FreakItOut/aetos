// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  conversationDevices: vi.fn(),
  safetyNumberForDevice: vi.fn(),
  peerIdentitySigningPublicKey: vi.fn(),
  toDataURL: vi.fn(),
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({
    status: 'ready',
    fingerprint: 'aaaaaaaaaaaaaaaa',
    e2ee: {
      safetyNumberForDevice: mocks.safetyNumberForDevice,
      peerIdentitySigningPublicKey: mocks.peerIdentitySigningPublicKey,
      safetyNumberFor: vi.fn(),
    },
  }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    conversationDevices: mocks.conversationDevices,
    currentDeviceId: '22222222-2222-4222-8222-222222222222',
  },
}));

vi.mock('qrcode', () => ({ toDataURL: mocks.toDataURL }));

import { I18nProvider } from '../src/i18n/I18nProvider';
import { SafetyNumberDialog } from '../src/chat/SafetyNumberDialog';
import { buildSafetyQr } from '../src/chat/safetyQr';
import { resolveSafetyConfirmation, safetyFingerprintKey } from '../src/chat/safetyVerification';
import { deviceFingerprintFromKey } from '../src/lib/identityFingerprint';

const CONVERSATION = '11111111-1111-4111-8111-111111111111';
const PEER_DEVICE = '33333333-3333-4333-8333-333333333333';
const NUMBER = '12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890';
const OTHER_NUMBER = '99999 99999 99999 99999 99999 99999 99999 99999 99999 99999 99999 99999';
const OWN_FP = 'aaaaaaaaaaaaaaaa';

// 32-Byte base64url key whose SDK fingerprint is deterministic per input.
const PEER_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

beforeEach(() => {
  localStorage.clear();
  mocks.conversationDevices.mockReset();
  mocks.safetyNumberForDevice.mockReset();
  mocks.peerIdentitySigningPublicKey.mockReset();
  mocks.toDataURL.mockReset();

  mocks.conversationDevices.mockResolvedValue([
    {
      deviceId: PEER_DEVICE,
      userId: '44444444-4444-4444-8444-444444444444',
      handle: 'bob',
      name: 'Bob-Phone',
      platform: 'web',
      hasKeys: true,
      own: false,
    },
  ]);
  mocks.safetyNumberForDevice.mockResolvedValue(NUMBER);
  mocks.peerIdentitySigningPublicKey.mockResolvedValue(PEER_KEY);
  mocks.toDataURL.mockResolvedValue('data:image/png;base64,qr');
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

function renderDialog(onClose = vi.fn()): ReturnType<typeof vi.fn> {
  render(
    <I18nProvider>
      <SafetyNumberDialog conversationId={CONVERSATION} onClose={onClose} />
    </I18nProvider>,
  );
  return onClose;
}

describe('SafetyNumberDialog – QR & Bestätigung', () => {
  it('zeigt die Safety Number formatiert und den Peer-Fingerprint', async () => {
    renderDialog();
    await waitFor(() => expect(screen.getByText(NUMBER)).toBeTruthy());
    const peerFp = deviceFingerprintFromKey(PEER_KEY);
    expect(peerFp).not.toBeNull();
    await waitFor(() =>
      expect(screen.getByText(new RegExp(peerFp ?? 'x'))).toBeTruthy(),
    );
  });

  it('erzeugt beim „QR anzeigen" einen QR aus Nummer + eigenem Fingerprint', async () => {
    renderDialog();
    await screen.findByText(NUMBER);

    fireEvent.click(screen.getByTestId(`safety-qr-toggle-${PEER_DEVICE}`));

    await waitFor(() => expect(mocks.toDataURL).toHaveBeenCalledTimes(1));
    const [text, options] = mocks.toDataURL.mock.calls[0] as [string, { width?: number }];
    expect(text).toBe(buildSafetyQr({ generatorFingerprint: OWN_FP, number: NUMBER }));
    expect(options.width).toBe(240);
    await waitFor(() =>
      expect(screen.getByAltText('QR-Code der Safety Number')).toBeTruthy(),
    );
  });

  it('vergleicht eingefügten Code, bestätigt und speichert persistent', async () => {
    renderDialog();
    await screen.findByText(NUMBER);

    const qr = buildSafetyQr({
      generatorFingerprint: deviceFingerprintFromKey(PEER_KEY) ?? 'x',
      number: NUMBER,
    });
    fireEvent.change(screen.getByTestId('safety-qr-manual'), { target: { value: qr } });
    fireEvent.click(screen.getByTestId('safety-qr-compare'));

    await waitFor(() => expect(screen.getByTestId('safety-qr-result').textContent).toContain('Übereinstimmung'));
    fireEvent.click(screen.getByTestId('safety-qr-confirm'));

    const pairKey = safetyFingerprintKey(
      OWN_FP,
      deviceFingerprintFromKey(PEER_KEY) as string,
    );
    expect(resolveSafetyConfirmation(CONVERSATION, pairKey).state).toBe('confirmed');
    // Anzeige wechselt auf „bestätigt".
    await waitFor(() =>
      expect(document.body.textContent).toContain('Bestätigt am'),
    );
  });

  it('andere Nummer → kein Bestätigen-Button, kein Speichern', async () => {
    renderDialog();
    await screen.findByText(NUMBER);

    fireEvent.change(screen.getByTestId('safety-qr-manual'), { target: { value: OTHER_NUMBER } });
    fireEvent.click(screen.getByTestId('safety-qr-compare'));

    await waitFor(() =>
      expect(screen.getByTestId('safety-qr-result').textContent).toContain('stimmt nicht überein'),
    );
    expect(screen.queryByTestId('safety-qr-confirm')).toBeNull();
  });

  it('ungültige Eingabe meldet klar', async () => {
    renderDialog();
    await screen.findByText(NUMBER);

    fireEvent.change(screen.getByTestId('safety-qr-manual'), { target: { value: 'hallo' } });
    fireEvent.click(screen.getByTestId('safety-qr-compare'));

    await waitFor(() =>
      expect(screen.getByTestId('safety-qr-result').textContent).toContain('Kein gültiger Safety-Code'),
    );
  });

  it('geänderter Peer-Fingerprint warnt und setzt die Bestätigung zurück', async () => {
    const oldPair = safetyFingerprintKey(OWN_FP, 'ffffffffffffffff');
    localStorage.setItem(
      'nexus.safety.verified.v2',
      JSON.stringify({
        [`${CONVERSATION}::${oldPair}`]: {
          fingerprint: oldPair,
          confirmedAt: '2026-11-01T10:00:00.000Z',
        },
      }),
    );

    renderDialog();
    await screen.findByText(NUMBER);

    await waitFor(() => expect(screen.getByTestId('safety-reset-warning')).toBeTruthy());
    expect(screen.getByTestId(`safety-device-${PEER_DEVICE}`).textContent).toContain(
      'Frühere Bestätigung',
    );
  });

  it('bietet ohne BarcodeDetector den Klartext-Fallback an', async () => {
    // jsdom hat keinen BarcodeDetector → Hinweis statt Scan-Button.
    renderDialog();
    await screen.findByText(NUMBER);
    expect(screen.queryByTestId('safety-qr-scan')).toBeNull();
    expect(screen.getByTestId('safety-qr-scan-unsupported')).toBeTruthy();
    expect(screen.getByTestId('safety-qr-manual')).toBeTruthy();
  });
});
