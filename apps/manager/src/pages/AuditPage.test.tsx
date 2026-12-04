// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AuditEntry, AuditQuery } from '../lib/audit';

const ipc = vi.hoisted(() => ({ auditLog: vi.fn() }));

vi.mock('../lib/ipc', () => ipc);

import { AuditPage } from './AuditPage';

const ALICE_ENTRY: AuditEntry = {
  id: 'e1',
  action: 'admin.user.update',
  actorUserId: '11111111-2222-3333-4444-555555555555',
  actorHandle: 'alice',
  target: 'bob',
  ip: '203.0.113.7',
  meta: { changed: ['isAdmin'] },
  createdAt: '2026-12-01T10:00:00.000Z',
};

const SYSTEM_ENTRY: AuditEntry = {
  id: 'e2',
  action: 'session.revoked',
  actorUserId: null,
  actorHandle: null,
  target: null,
  ip: null,
  meta: null,
  createdAt: '2026-12-01T09:00:00.000Z',
};

function lastQuery(): AuditQuery {
  const call = ipc.auditLog.mock.calls.at(-1);
  return (call?.[0] ?? {}) as AuditQuery;
}

beforeEach(() => {
  ipc.auditLog.mockReset();
  ipc.auditLog.mockResolvedValue({ entries: [ALICE_ENTRY, SYSTEM_ENTRY], nextBefore: null });
});

describe('AuditPage', () => {
  it('zeigt Tabelle, Badges und Akteur-Fallback', async () => {
    render(<AuditPage />);

    const aliceRow = await screen.findByTestId('audit-row-e1');
    expect(within(aliceRow).getByText('alice')).toBeTruthy();
    expect(within(aliceRow).getByText('admin.user.update')).toBeTruthy();
    expect(within(aliceRow).getByText('bob')).toBeTruthy();
    expect(within(aliceRow).getByText('203.0.113.7')).toBeTruthy();

    const adminBadge = screen.getByTestId('audit-badge-e1');
    expect(adminBadge.getAttribute('data-category')).toBe('admin');
    expect(adminBadge.textContent).toBe('Admin');

    const systemRow = screen.getByTestId('audit-row-e2');
    expect(within(systemRow).getByText('System')).toBeTruthy();
    expect(screen.getByTestId('audit-badge-e2').getAttribute('data-category')).toBe('session');
  });

  it('klappt Meta-JSON auf und wieder zu', async () => {
    render(<AuditPage />);
    await screen.findByTestId('audit-row-e1');

    expect(screen.queryByTestId('audit-meta-e1')).toBeNull();
    fireEvent.click(screen.getByTestId('audit-details-e1'));

    const meta = await screen.findByTestId('audit-meta-e1');
    expect(meta.textContent).toContain('isAdmin');

    fireEvent.click(screen.getByTestId('audit-details-e1'));
    await waitFor(() => expect(screen.queryByTestId('audit-meta-e1')).toBeNull());
  });

  it('baut den Filter-Query aus Dropdown, Freitext und Zeitraum', async () => {
    render(<AuditPage />);
    await screen.findByTestId('audit-row-e1');

    fireEvent.change(screen.getByTestId('audit-filter-action-preset'), {
      target: { value: 'admin.*' },
    });
    fireEvent.change(screen.getByTestId('audit-filter-actor'), { target: { value: ' alice ' } });
    fireEvent.change(screen.getByTestId('audit-filter-target'), { target: { value: 'bob' } });
    fireEvent.change(screen.getByTestId('audit-filter-from'), {
      target: { value: '2026-12-01T00:00' },
    });
    fireEvent.change(screen.getByTestId('audit-filter-to'), {
      target: { value: '2026-12-02T00:00' },
    });
    fireEvent.change(screen.getByTestId('audit-filter-limit'), { target: { value: '100' } });
    fireEvent.click(screen.getByTestId('audit-apply'));

    await waitFor(() => expect(ipc.auditLog.mock.calls.length).toBeGreaterThanOrEqual(2));
    const query = lastQuery();
    expect(query).toMatchObject({
      limit: 100,
      action: 'admin.*',
      actorUserId: 'alice',
      target: 'bob',
    });
    expect(typeof query.from).toBe('string');
    expect(typeof query.to).toBe('string');
    expect(query.before).toBeUndefined();
  });

  it('lädt ältere Einträge über nextBefore nach', async () => {
    ipc.auditLog
      .mockResolvedValueOnce({ entries: [ALICE_ENTRY], nextBefore: 'e1' })
      .mockResolvedValueOnce({ entries: [SYSTEM_ENTRY], nextBefore: null });

    render(<AuditPage />);
    await screen.findByTestId('audit-row-e1');

    fireEvent.click(screen.getByTestId('audit-more'));

    await screen.findByTestId('audit-row-e2');
    expect(screen.getByTestId('audit-row-e1')).toBeTruthy();
    expect(lastQuery()).toMatchObject({ limit: 50, before: 'e1' });
    await waitFor(() => expect(screen.queryByTestId('audit-more')).toBeNull());
    expect(screen.getByText(/Ende erreicht/)).toBeTruthy();
  });

  it('zeigt den Leerzustand ohne Einträge', async () => {
    ipc.auditLog.mockResolvedValueOnce({ entries: [], nextBefore: null });
    render(<AuditPage />);

    const empty = await screen.findByTestId('audit-empty');
    expect(empty.textContent).toContain('Keine Einträge gefunden');
    expect(screen.queryByTestId('audit-error')).toBeNull();
  });

  it('zeigt den Fehlerzustand mit Handlungshinweis', async () => {
    ipc.auditLog.mockRejectedValueOnce(new Error('Server offline'));
    render(<AuditPage />);

    const error = await screen.findByTestId('audit-error');
    expect(error.textContent).toContain('Server offline');
    expect(error.textContent).toContain('Was tun?');
    expect(screen.queryByTestId('audit-empty')).toBeNull();
  });

  it('setzt Filter und Limit zurück', async () => {
    render(<AuditPage />);
    await screen.findByTestId('audit-row-e1');

    fireEvent.change(screen.getByTestId('audit-filter-target'), { target: { value: 'bob' } });
    fireEvent.change(screen.getByTestId('audit-filter-limit'), { target: { value: '200' } });
    fireEvent.click(screen.getByTestId('audit-apply'));
    await waitFor(() => expect(lastQuery()).toMatchObject({ limit: 200, target: 'bob' }));

    fireEvent.click(screen.getByTestId('audit-reset'));
    await waitFor(() => expect(lastQuery()).toEqual({ limit: 50 }));
  });

  it('kopiert eine Zeile in die Zwischenablage', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<AuditPage />);
    await screen.findByTestId('audit-row-e1');
    fireEvent.click(screen.getByTestId('audit-copy-e1'));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain('Aktion: admin.user.update');
    expect((await screen.findByTestId('audit-copy-e1')).textContent).toBe('Kopiert');
  });
});
