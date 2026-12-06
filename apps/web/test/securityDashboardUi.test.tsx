// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary, Device } from '@nexus/protocol';

const mocks = vi.hoisted(() => ({
  devices: vi.fn(),
  conversationDevices: vi.fn(),
  revokeOtherSessions: vi.fn(),
  safetyNumberForDevice: vi.fn(),
  peerIdentitySigningPublicKey: vi.fn(),
  lock: vi.fn(),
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
    lock: mocks.lock,
  }),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    devices: mocks.devices,
    conversationDevices: mocks.conversationDevices,
    revokeOtherSessions: mocks.revokeOtherSessions,
    currentDeviceId: '22222222-2222-4222-8222-222222222222',
  },
}));

vi.mock('../src/lib/outbox', () => ({
  listOutboxEntries: vi.fn(async () => []),
}));

vi.mock('../src/e2ee/KeyBackupActions', () => ({
  KeyBackupActions: () => <div data-testid="key-backup-actions" />,
}));

import { I18nProvider } from '../src/i18n/I18nProvider';
import { SecurityDashboard } from '../src/components/SecurityDashboard';
import { resetSecurityMetaForTests, recordKeyRotation } from '../src/lib/securityDashboard';
import { DAY_MS } from '../src/lib/securityDashboard';

const NOW = new Date('2026-12-06T12:00:00.000Z');

function device(id: string, overrides: Partial<Device> = {}): Device {
  return {
    id,
    name: `Gerät ${id}`,
    platform: 'web',
    createdAt: NOW.toISOString(),
    lastSeenAt: NOW.toISOString(),
    revokedAt: null,
    current: false,
    ...overrides,
  };
}

function dm(id: string, title: string | null = null): ConversationSummary {
  return {
    id,
    kind: 'dm',
    title,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: NOW.toISOString(),
    members: [],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
  };
}

function renderDashboard(conversations: ConversationSummary[] = []): void {
  render(
    <I18nProvider>
      <SecurityDashboard conversations={conversations} now={NOW} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetSecurityMetaForTests();
  mocks.devices.mockReset();
  mocks.conversationDevices.mockReset();
  mocks.revokeOtherSessions.mockReset();
  mocks.devices.mockResolvedValue([
    device('11111111-1111-4111-8111-111111111111', { current: true, name: 'Laptop' }),
    device('22222222-2222-4222-8222-222222222222', { name: 'Handy' }),
    device('33333333-3333-4333-8333-333333333333', { revokedAt: NOW.toISOString() }),
  ]);
  mocks.conversationDevices.mockResolvedValue([]);
  // Frisch rotiert → kein Banner.
  recordKeyRotation(NOW);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Sicherheits-Dashboard – Kennzahlen', () => {
  it('zeigt E2EE-Status, Fingerprint und aktive Geräte (ohne widerrufene)', async () => {
    renderDashboard();

    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());
    expect(screen.getByTestId('security-e2ee-state').textContent).toContain('Entsperrt');
    expect(screen.getByTestId('security-e2ee-fingerprint').textContent).toContain(
      'aaaaaaaaaaaaaaaa',
    );
    await waitFor(() =>
      expect(screen.getByTestId('security-devices-active').textContent).toContain('2 aktive Geräte'),
    );
    expect(screen.getByTestId('security-devices-current').textContent).toContain('Laptop');
  });

  it('warnt bei fehlender Sicherung', async () => {
    renderDashboard();
    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());

    expect(screen.getByTestId('security-backup-last').textContent).toContain('Nie gesichert');
  });

  it('zeigt kein Rotations-Banner bei frischer Rotation', async () => {
    renderDashboard();
    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());
    expect(screen.queryByTestId('security-rotation-banner')).toBeNull();
  });

  it('erinnert ab 60 Tagen an die Rotation', async () => {
    recordKeyRotation(new Date(NOW.getTime() - 61 * DAY_MS));
    renderDashboard();
    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());
    expect(screen.getByTestId('security-rotation-banner')).toBeTruthy();
    expect(screen.getByTestId('security-rotation-last').textContent).toContain('61');
  });

  it('Rotation ohne weitere Sitzungen meldet ehrlich „nichts zu tun"', async () => {
    mocks.revokeOtherSessions.mockResolvedValue({ revoked: 0 });
    renderDashboard();
    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('security-rotate'));
    await waitFor(() =>
      expect(screen.getByTestId('security-rotation-notice').textContent).toContain(
        'nichts zu rotieren',
      ),
    );
  });

  it('Rotation mit Sitzungen meldet Erfolg', async () => {
    mocks.revokeOtherSessions.mockResolvedValue({ revoked: 2 });
    recordKeyRotation(new Date(NOW.getTime() - 61 * DAY_MS));
    renderDashboard();
    await waitFor(() => expect(mocks.devices).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId('security-rotation-banner-action'));
    await waitFor(() =>
      expect(screen.getByTestId('security-rotation-notice').textContent).toContain(
        '2 Sitzungen abgemeldet',
      ),
    );
  });
});

describe('Sicherheits-Dashboard – Safety-Number-Status', () => {
  it('zeigt unbestätigte Kontakte und zählt bestätigte', async () => {
    mocks.conversationDevices.mockResolvedValue([
      {
        deviceId: 'peer-1',
        userId: '44444444-4444-4444-8444-444444444444',
        handle: 'bob',
        name: 'Bob-Phone',
        platform: 'web',
        hasKeys: true,
        own: false,
      },
    ]);
    mocks.safetyNumberForDevice.mockResolvedValue('12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890');
    mocks.peerIdentitySigningPublicKey.mockResolvedValue('bbbbbbbbbbbbbbbb');

    renderDashboard([dm('11111111-1111-4111-8111-111111111111', 'Bob')]);

    await waitFor(() =>
      expect(screen.getByTestId('security-safety-11111111-1111-4111-8111-111111111111')).toBeTruthy(),
    );
    const row = screen.getByTestId('security-safety-11111111-1111-4111-8111-111111111111');
    expect(row.textContent).toContain('Bob');
    expect(row.textContent).toContain('Unbestätigt');
  });
});
