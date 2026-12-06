// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { resetContactsCache, saveContact } from '../src/lib/contacts';
import { ConversationList } from '../src/chat/ConversationList';
import { conversationTitle } from '../src/chat/conversationSort';
import { resetUnreadMarkerCache, setUnreadMarker } from '../src/lib/unreadMarkers';

function conversation(
  id: string,
  title: string | null,
  overrides: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    kind: 'dm',
    title,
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
        displayName: 'Alice Liddell',
        role: 'member',
        joinedAt: '2026-12-04T10:00:00.000Z',
      },
    ],
    lastMessage: {
      seq: 5,
      senderUserId: 'u1',
      kind: 'text',
      createdAt: '2026-12-04T10:00:00.000Z',
    },
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
    ...overrides,
  } as ConversationSummary;
}

beforeEach(() => {
  localStorage.clear();
  resetContactsCache();
  resetUnreadMarkerCache();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetContactsCache();
  resetUnreadMarkerCache();
});

describe('Spitzname in der Anzeige', () => {
  it('conversationTitle bevorzugt den lokalen Spitznamen', () => {
    saveContact({ handle: 'alice', alias: 'Alex' });
    const conv = conversation('c1', null);
    expect(conversationTitle(conv, 'me', 'de', [])).toBe('Alice Liddell');
    // Kontaktliste explizit übergeben (reine Funktion).
    const contacts = [
      {
        handle: 'alice',
        alias: 'Alex',
        note: '',
        favorite: false,
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    expect(conversationTitle(conv, 'me', 'de', contacts)).toBe('Alex');
  });

  it('die Chat-Liste zeigt den Spitznamen aus dem lokalen Adressbuch', () => {
    saveContact({ handle: 'alice', alias: 'Alex' });
    render(
      <I18nProvider>
        <ConversationList
          conversations={[conversation('c1', null)]}
          selectedId={null}
          myUserId="me"
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Alex')).toBeTruthy();
    expect(screen.queryByText('Alice Liddell')).toBeNull();
  });

  it('ohne Spitznamen bleibt der Server-Anzeigename', () => {
    render(
      <I18nProvider>
        <ConversationList
          conversations={[conversation('c1', null)]}
          selectedId={null}
          myUserId="me"
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.getByText('Alice Liddell')).toBeTruthy();
  });
});

describe('„neu seit" in der Liste', () => {
  it('zeigt den Marker, wenn die letzte Nachricht neuer ist', () => {
    setUnreadMarker('c1', 3);
    render(
      <I18nProvider>
        <ConversationList
          conversations={[conversation('c1', 'Team')]}
          selectedId={null}
          myUserId="me"
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.getByTestId('conversation-new-since')).toBeTruthy();
  });

  it('zeigt nichts, wenn die letzte Nachricht vor dem Marker liegt', () => {
    setUnreadMarker('c1', 5);
    render(
      <I18nProvider>
        <ConversationList
          conversations={[conversation('c1', 'Team')]}
          selectedId={null}
          myUserId="me"
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByTestId('conversation-new-since')).toBeNull();
  });

  it('Suchfilter findet den Chat über den Spitznamen', () => {
    saveContact({ handle: 'alice', alias: 'Alex' });
    render(
      <I18nProvider>
        <ConversationList
          conversations={[conversation('c1', null)]}
          selectedId={null}
          myUserId="me"
          onSelect={() => undefined}
        />
      </I18nProvider>,
    );
    const input = screen.getByTestId('conversation-search');
    fireEvent.change(input, { target: { value: 'alex' } });
    // Debounce: der Treffer bleibt sichtbar (Alex).
    expect(screen.getByText('Alex')).toBeTruthy();
  });
});
