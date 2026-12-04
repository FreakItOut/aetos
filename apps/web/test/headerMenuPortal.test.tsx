// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { ConversationHeader } from '../src/chat/ConversationHeader';
import { ConversationList } from '../src/chat/ConversationList';
import { usePreferences, conversationMuteUntil, resetPreferencesCache, setConversationMuteFor } from '../src/lib/preferences';
import { resetMentionStore } from '../src/chat/mentionStore';

const conversation: ConversationSummary = {
  id: 'c1',
  kind: 'group',
  title: 'Projektteam',
  e2eeMode: 'ratchet',
  keyEpoch: 0,
  createdAt: '2026-12-04T10:00:00.000Z',
  members: [
    {
      userId: 'me',
      handle: 'me',
      displayName: 'Ich',
      role: 'member',
      joinedAt: '2026-12-04T10:00:00.000Z',
    },
    {
      userId: 'u1',
      handle: 'alice',
      displayName: 'Alice',
      role: 'member',
      joinedAt: '2026-12-04T10:00:00.000Z',
    },
  ],
  lastMessage: {
    seq: 3,
    senderUserId: 'u1',
    kind: 'text',
    createdAt: '2026-12-04T10:00:00.000Z',
  },
  lastReadSeq: 0,
  unreadCount: 1,
  favorite: false,
  archived: false,
} as ConversationSummary;

const onOpenSafety = vi.fn();

function Harness(): ReactNode {
  const preferences = usePreferences();
  const mutedUntil = conversationMuteUntil('c1', preferences);
  return (
    <>
      <ConversationHeader
        conversation={conversation}
        myUserId="me"
        showMembers
        onToggleMembers={vi.fn()}
        onOpenSafetyNumber={onOpenSafety}
        mutedUntil={mutedUntil}
        onSetMute={(duration) => {
          const ms =
            duration === 'off'
              ? ('off' as const)
              : duration === 'forever'
                ? null
                : duration === '1h'
                  ? 60 * 60 * 1000
                  : duration === '8h'
                    ? 8 * 60 * 60 * 1000
                    : 7 * 24 * 60 * 60 * 1000;
          setConversationMuteFor('c1', ms);
        }}
      />
      <ConversationList
        conversations={[conversation]}
        selectedId="c1"
        myUserId="me"
        onSelect={vi.fn()}
      />
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  resetMentionStore();
  onOpenSafety.mockReset();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPreferencesCache();
});

describe('Header-Popover über Chat-Ebenen', () => {
  it('öffnet per Maus, wählt „Immer“, schließt und zeigt das Stumm-Symbol in der Liste', async () => {
    render(<Harness />);
    const trigger = screen.getByTestId('conversation-mute');
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);

    const menu = screen.getByTestId('conversation-mute-menu');
    expect(menu.parentElement).toBe(document.body);
    expect(menu.className).toContain('z-[1000]');
    expect(menu.getAttribute('role')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(5);

    fireEvent.click(screen.getByTestId('conversation-mute-forever'));

    await waitFor(() => expect(screen.queryByTestId('conversation-mute-menu')).toBeNull());
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    await waitFor(() =>
      expect(screen.getByTestId('conversation-muted-indicator')).toBeTruthy(),
    );
    expect(trigger.getAttribute('aria-label')).toContain('unbegrenzt');
  });

  it('schließt per Escape und gibt den Fokus an den Trigger zurück', () => {
    render(<Harness />);
    const trigger = screen.getByTestId('conversation-mute');
    fireEvent.click(trigger);
    expect(screen.getByTestId('conversation-mute-menu')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('conversation-mute-menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('schließt per Außenklick', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('conversation-mute'));
    expect(screen.getByTestId('conversation-mute-menu')).toBeTruthy();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('conversation-mute-menu')).toBeNull();
  });

  it('rendert auch das Mehr-Menü im Portal über der Nachrichtenebene', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('conversation-menu'));
    const menu = screen.getByTestId('conversation-more-menu');
    expect(menu.parentElement).toBe(document.body);
    fireEvent.click(screen.getByTestId('conversation-menu-safety'));
    expect(onOpenSafety).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('conversation-more-menu')).toBeNull();
  });
});
