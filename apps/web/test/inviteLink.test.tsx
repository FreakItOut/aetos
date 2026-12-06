// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import {
  formatInviteExpiry,
  inviteCodeFromInput,
  inviteLinkFor,
} from '../src/lib/inviteLink';

const mocks = vi.hoisted(() => ({
  previewConversationInvite: vi.fn(),
  acceptConversationInvite: vi.fn(),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    previewConversationInvite: mocks.previewConversationInvite,
    acceptConversationInvite: mocks.acceptConversationInvite,
  },
}));

import { JoinPage } from '../src/pages/Join';

afterEach(() => {
  cleanup();
  mocks.previewConversationInvite.mockReset();
  mocks.acceptConversationInvite.mockReset();
});

function renderJoin(code: string): void {
  render(
    <I18nProvider>
      <MemoryRouter initialEntries={[`/join/${code}`]}>
        <Routes>
          <Route path="/join/:code" element={<JoinPage />} />
          <Route path="/" element={<p>Chats</p>} />
        </Routes>
      </MemoryRouter>
    </I18nProvider>,
  );
}

describe('Einladungslink-Helfer', () => {
  it('baut Links relativ zur Origin und kodiert den Code', () => {
    expect(inviteLinkFor('abcd2345', 'https://chat.example')).toBe(
      'https://chat.example/join/abcd2345',
    );
    expect(inviteLinkFor('ab/cd', 'https://chat.example')).toBe(
      'https://chat.example/join/ab%2Fcd',
    );
  });

  it('erkennt Codes aus vollen Links und rohen Eingaben', () => {
    expect(inviteCodeFromInput('https://chat.example/join/abcd2345')).toBe('abcd2345');
    expect(inviteCodeFromInput('  abcd2345 ')).toBe('abcd2345');
    expect(inviteCodeFromInput('kurz')).toBeNull();
    expect(inviteCodeFromInput('mit leerzeichen')).toBeNull();
    expect(inviteCodeFromInput('')).toBeNull();
  });

  it('formatiert den Ablauf ehrlich (Tage, Stunden, abgelaufen)', () => {
    const now = new Date('2026-12-06T10:00:00.000Z');
    expect(formatInviteExpiry('2026-12-09T10:00:00.000Z', now, 'de')).toBe('in 3 Tagen');
    expect(formatInviteExpiry('2026-12-07T12:00:00.000Z', now, 'de')).toBe('in 1 Tag');
    expect(formatInviteExpiry('2026-12-06T14:00:00.000Z', now, 'de')).toBe('in 4 Stunden');
    expect(formatInviteExpiry('2026-12-05T10:00:00.000Z', now, 'de')).toBe('abgelaufen');
    expect(formatInviteExpiry('2026-12-09T10:00:00.000Z', now, 'en')).toBe('in 3 days');
  });
});

describe('Join-Seite', () => {
  it('zeigt Vorschau und tritt per Button bei', async () => {
    mocks.previewConversationInvite.mockResolvedValue({
      conversationId: 'c1',
      kind: 'group',
      title: 'Team Alpha',
      memberCount: 4,
      expiresAt: '2026-12-13T10:00:00.000Z',
      alreadyMember: false,
    });
    mocks.acceptConversationInvite.mockResolvedValue({
      conversation: { id: 'c1' },
      joined: true,
    });

    renderJoin('abcd2345');

    expect(await screen.findByText('Einladung zu „Team Alpha"')).toBeTruthy();
    expect(screen.getByText('4 Mitglieder')).toBeTruthy();
    await waitFor(() => expect(mocks.previewConversationInvite).toHaveBeenCalledWith('abcd2345'));

    fireEvent.click(screen.getByTestId('join-accept'));
    await waitFor(() => expect(mocks.acceptConversationInvite).toHaveBeenCalledWith('abcd2345'));
    await waitFor(() => expect(sessionStorage.getItem('nexus.openConversation')).toBe('c1'));
  });

  it('zeigt Fehler bei ungültigem Link', async () => {
    mocks.previewConversationInvite.mockRejectedValue(new Error('not found'));
    renderJoin('abcd2345');
    expect(
      await screen.findByText('Dieser Einladungslink ist ungültig oder abgelaufen.'),
    ).toBeTruthy();
    expect(screen.queryByTestId('join-accept')).toBeNull();
  });

  it('bietet bei bestehender Mitgliedschaft „Gruppe öffnen"', async () => {
    mocks.previewConversationInvite.mockResolvedValue({
      conversationId: 'c1',
      kind: 'group',
      title: 'Team Alpha',
      memberCount: 4,
      expiresAt: '2026-12-13T10:00:00.000Z',
      alreadyMember: true,
    });
    renderJoin('abcd2345');
    expect(
      await screen.findByText('Du bist bereits Mitglied dieser Gruppe.'),
    ).toBeTruthy();
    expect(screen.getByText('Gruppe öffnen')).toBeTruthy();
  });
});
