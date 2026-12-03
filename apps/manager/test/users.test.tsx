// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AdminUser } from '../src/lib/ipc';

const ipc = vi.hoisted(() => ({
  adminStats: vi.fn(),
  listUsers: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  resetUserPassword: vi.fn(),
  revokeUserSessions: vi.fn(),
  subscribeEvent: vi.fn(() => () => undefined),
}));

vi.mock('../src/lib/ipc', () => ipc);

import { UsersPage } from '../src/pages/UsersPage';

const alice: AdminUser = {
  id: 'u1',
  handle: 'alice',
  displayName: 'Alice',
  isAdmin: true,
  isDisabled: false,
  createdAt: '2026-11-01T10:00:00.000Z',
  lastSeenAt: null,
};
const bob: AdminUser = {
  id: 'u2',
  handle: 'bob',
  displayName: 'Bob',
  isAdmin: false,
  isDisabled: true,
  createdAt: '2026-11-02T10:00:00.000Z',
  lastSeenAt: '2026-11-27T09:00:00.000Z',
};

beforeEach(() => {
  ipc.adminStats.mockResolvedValue({
    users: 2,
    disabledUsers: 1,
    conversations: 3,
    messages: 9,
    activeSessions: 1,
    storageBytes: 1024,
  });
  ipc.listUsers.mockResolvedValue({ users: [alice, bob], nextCursor: null });
  ipc.createUser.mockResolvedValue({ user: alice });
  ipc.updateUser.mockResolvedValue({ user: alice });
  ipc.resetUserPassword.mockResolvedValue(undefined);
  ipc.revokeUserSessions.mockResolvedValue({ revoked: 2 });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('UsersPage', () => {
  it('zeigt Statistik und Benutzerliste', async () => {
    render(<UsersPage />);
    await screen.findByTestId('users-row-alice');
    expect(screen.getByTestId('users-stats').textContent).toContain('2');
    const aliceRow = screen.getByTestId('users-row-alice');
    expect(aliceRow.textContent).toContain('Admin');
    expect(screen.getByTestId('users-row-bob').textContent).toContain('Deaktiviert');
  });

  it('sucht debounced', async () => {
    render(<UsersPage />);
    await screen.findByTestId('users-row-alice');
    fireEvent.change(screen.getByTestId('users-search'), { target: { value: 'bob' } });
    await waitFor(() => expect(ipc.listUsers).toHaveBeenCalledWith({ query: 'bob' }), { timeout: 1500 });
  });

  it('legt einen Benutzer an', async () => {
    render(<UsersPage />);
    await screen.findByTestId('users-row-alice');
    fireEvent.click(screen.getByTestId('users-create'));
    fireEvent.change(screen.getByTestId('users-new-handle'), { target: { value: 'carol' } });
    fireEvent.change(screen.getByTestId('users-new-password'), { target: { value: 'langes-passwort' } });
    fireEvent.click(screen.getByTestId('users-new-submit'));

    await waitFor(() =>
      expect(ipc.createUser).toHaveBeenCalledWith(
        expect.objectContaining({ handle: 'carol', password: 'langes-passwort', isAdmin: false }),
      ),
    );
  });

  it('deaktiviert nach Bestätigung und aktiviert', async () => {
    render(<UsersPage />);
    const aliceRow = await screen.findByTestId('users-row-alice');
    fireEvent.click(within(aliceRow).getByTestId('user-disable'));
    await waitFor(() =>
      expect(ipc.updateUser).toHaveBeenCalledWith('u1', { isDisabled: true }),
    );

    const bobRow = screen.getByTestId('users-row-bob');
    fireEvent.click(within(bobRow).getByTestId('user-enable'));
    await waitFor(() =>
      expect(ipc.updateUser).toHaveBeenCalledWith('u2', { isDisabled: false }),
    );
  });

  it('setzt Passwort zurück und validiert mindestens 12 Zeichen', async () => {
    render(<UsersPage />);
    const row = await screen.findByTestId('users-row-alice');
    fireEvent.click(within(row).getByTestId('user-reset-password'));
    fireEvent.change(screen.getByTestId('user-reset-input'), { target: { value: 'kurz' } });
    fireEvent.click(screen.getByTestId('user-reset-submit'));
    expect(screen.getByText(/mindestens 12 Zeichen/)).toBeTruthy();

    fireEvent.change(screen.getByTestId('user-reset-input'), { target: { value: 'neues-passwort' } });
    fireEvent.click(screen.getByTestId('user-reset-submit'));
    await waitFor(() =>
      expect(ipc.resetUserPassword).toHaveBeenCalledWith('u1', 'neues-passwort', false),
    );
  });

  it('entfernt auf Wunsch auch Passkeys', async () => {
    render(<UsersPage />);
    const row = await screen.findByTestId('users-row-alice');
    fireEvent.click(within(row).getByTestId('user-reset-password'));
    fireEvent.change(screen.getByTestId('user-reset-input'), { target: { value: 'neues-passwort' } });
    fireEvent.click(screen.getByTestId('user-reset-passkeys'));
    fireEvent.click(screen.getByTestId('user-reset-submit'));

    await waitFor(() =>
      expect(ipc.resetUserPassword).toHaveBeenCalledWith('u1', 'neues-passwort', true),
    );
  });

  it('ändert bei abgebrochener Bestätigung nichts', async () => {
    render(<UsersPage />);
    const row = await screen.findByTestId('users-row-alice');
    fireEvent.click(within(row).getByTestId('user-reset-password'));
    fireEvent.change(screen.getByTestId('user-reset-input'), { target: { value: 'neues-passwort' } });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    fireEvent.click(screen.getByTestId('user-reset-submit'));

    expect(ipc.resetUserPassword).not.toHaveBeenCalled();
  });

  it('widerruft Sitzungen und ändert Admin-Rechte', async () => {
    render(<UsersPage />);
    const row = await screen.findByTestId('users-row-alice');
    fireEvent.click(within(row).getByTestId('user-revoke'));
    await waitFor(() => expect(ipc.revokeUserSessions).toHaveBeenCalledWith('u1'));

    fireEvent.click(within(row).getByTestId('user-toggle-admin'));
    await waitFor(() => expect(ipc.updateUser).toHaveBeenCalledWith('u1', { isAdmin: false }));
  });

  it('zeigt Fehler mit Handlungshinweis', async () => {
    ipc.listUsers.mockRejectedValueOnce(new Error('Server offline'));
    render(<UsersPage />);
    await waitFor(() => expect(screen.getByText(/Server offline/)).toBeTruthy());
    expect(screen.getByText(/Was tun\?/)).toBeTruthy();
  });
});
