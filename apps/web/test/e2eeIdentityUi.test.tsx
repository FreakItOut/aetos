// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({
    status: 'locked',
    hasSalt: true,
    e2ee: null,
    fingerprint: null,
    error: 'Die E2EE-Identität dieses Geräts hat sich geändert (Speicher gelöscht?). Bitte erneut anmelden — dann wird ein neues Gerät angelegt.',
    orphanedStore: false,
    unlock: vi.fn(async () => undefined),
    setup: vi.fn(async () => undefined),
    lock: vi.fn(),
    resetLocalData: vi.fn(async () => undefined),
  }),
}));

import { E2EEUnlockScreen } from '../src/chat/E2EEUnlock';

afterEach(cleanup);

describe('E2EEUnlock – Identitätswechsel', () => {
  it('zeigt den spezifischen Fehlertext sichtbar', () => {
    render(<E2EEUnlockScreen />);
    expect(screen.getByText(/E2EE-Identität dieses Geräts hat sich geändert/)).toBeTruthy();
    expect(screen.getByText(/erneut anmelden/)).toBeTruthy();
  });
});
