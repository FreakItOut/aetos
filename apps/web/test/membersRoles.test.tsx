// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { resetContactsCache } from '../src/lib/contacts';

const mocks = vi.hoisted(() => ({
  setConversationMemberRole: vi.fn(),
  removeConversationMember: vi.fn(),
  addConversationMember: vi.fn(),
}));

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    myUserId: 'admin',
    presenceOf: () => 'online',
    addConversationMember: mocks.addConversationMember,
    removeConversationMember: mocks.removeConversationMember,
    setConversationMemberRole: mocks.setConversationMemberRole,
  }),
}));

import { MembersSidebar } from '../src/chat/MembersSidebar';

function group(myRole: 'admin' | 'member'): ConversationSummary {
  return {
    id: 'c1',
    kind: 'group',
    title: 'Team',
    e2eeMode: 'sender_key',
    keyEpoch: 1,
    createdAt: '2026-12-04T10:00:00.000Z',
    members: [
      {
        userId: 'admin',
        handle: 'admin',
        displayName: 'Ada',
        role: myRole,
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
      {
        userId: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        role: 'admin',
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
      {
        userId: 'u2',
        handle: 'bob',
        displayName: 'Bob',
        role: 'member',
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
    ],
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
  } as ConversationSummary;
}

function renderSidebar(myRole: 'admin' | 'member'): void {
  render(
    <I18nProvider>
      <MembersSidebar conversation={group(myRole)} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  resetContactsCache();
  mocks.setConversationMemberRole.mockReset();
  mocks.removeConversationMember.mockReset();
  mocks.addConversationMember.mockReset();
  mocks.setConversationMemberRole.mockResolvedValue(group('admin'));
});

afterEach(() => {
  cleanup();
  resetContactsCache();
});

describe('Mitgliederleiste: Rollen', () => {
  it('zeigt Rollen-Badges und den Einladungslink nur für Admins', () => {
    renderSidebar('admin');
    // Zwei Admins (Ada + Alice) → zwei Badges.
    expect(screen.getAllByTestId('member-admin-badge')).toHaveLength(2);
    expect(screen.getByTestId('members-invite')).toBeTruthy();
    // Die Rolle steht zusätzlich als Text an jeder Zeile.
    expect(screen.getAllByText(/Admin/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Mitglied/).length).toBeGreaterThan(0);
  });

  it('normale Mitglieder sehen keine Admin-Aktionen', () => {
    renderSidebar('member');
    expect(screen.queryByTestId('members-invite')).toBeNull();
    expect(screen.queryByTestId('member-role-toggle')).toBeNull();
    expect(screen.queryByTestId('member-remove')).toBeNull();
  });

  it('befördert und stuft über die API herab', async () => {
    renderSidebar('admin');
    const toggles = screen.getAllByTestId('member-role-toggle');
    // Bob (member) → befördern.
    const bobToggle = toggles[toggles.length - 1]!;
    fireEvent.click(bobToggle);
    await waitFor(() =>
      expect(mocks.setConversationMemberRole).toHaveBeenCalledWith('c1', 'u2', 'admin'),
    );
  });

  it('stufe Alice (Admin) herab', async () => {
    renderSidebar('admin');
    const toggles = screen.getAllByTestId('member-role-toggle');
    fireEvent.click(toggles[0]!);
    await waitFor(() =>
      expect(mocks.setConversationMemberRole).toHaveBeenCalledWith('c1', 'u1', 'member'),
    );
  });

  it('zeigt Fehler beim Rollenwechsel an', async () => {
    mocks.setConversationMemberRole.mockRejectedValue(new Error('Der letzte Admin kann nicht herabgestuft werden.'));
    renderSidebar('admin');
    fireEvent.click(screen.getAllByTestId('member-role-toggle')[0]!);
    expect(
      await screen.findByText('Der letzte Admin kann nicht herabgestuft werden.'),
    ).toBeTruthy();
  });
});
