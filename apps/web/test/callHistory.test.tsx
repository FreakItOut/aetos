// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CallSummary, ConversationSummary } from '@nexus/protocol';

const mocks = vi.hoisted(() => ({
  callHistory: vi.fn(),
}));

vi.mock('../src/lib/client', () => ({
  apiClient: { callHistory: mocks.callHistory },
}));

import { CallHistoryPanel } from '../src/call/CallHistoryPanel';

const CONVERSATION_ID = '22222222-2222-4222-8222-222222222222';

function call(overrides: Partial<CallSummary> = {}): CallSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    conversationId: CONVERSATION_ID,
    state: 'ended',
    initiatorUserId: 'me',
    initiatorName: 'Ich',
    startedAt: '2026-12-03T20:00:00.000Z',
    answeredAt: '2026-12-03T20:00:05.000Z',
    endedAt: '2026-12-03T20:01:10.000Z',
    endReason: 'ended',
    ...overrides,
  };
}

const conversations: ConversationSummary[] = [
  {
    id: CONVERSATION_ID,
    kind: 'group',
    title: 'Team',
    e2eeMode: 'sender_key',
    keyEpoch: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    lastMessage: null,
    lastReadSeq: 0,
    unreadCount: 0,
    favorite: false,
    archived: false,
    members: [
      {
        userId: 'me',
        handle: 'me',
        displayName: 'Ich',
        role: 'member',
        joinedAt: '2026-12-01T10:00:00.000Z',
      },
      {
        userId: '33333333-3333-4333-8333-333333333333',
        handle: 'alice',
        displayName: 'Alice',
        role: 'member',
        joinedAt: '2026-12-01T10:00:00.000Z',
      },
    ],
  },
];

function renderPanel(overrides: { onOpen?: (id: string) => void; onRedial?: (id: string) => void } = {}) {
  return render(
    <CallHistoryPanel
      myUserId="me"
      conversations={conversations}
      onClose={() => undefined}
      onOpenConversation={overrides.onOpen ?? (() => undefined)}
      onRedial={overrides.onRedial ?? (() => undefined)}
    />,
  );
}

beforeEach(() => {
  mocks.callHistory.mockReset();
});

afterEach(cleanup);

describe('Anrufhistorie', () => {
  it('rendert Richtung, Status und Dauer', async () => {
    mocks.callHistory.mockResolvedValueOnce([
      call(),
      call({
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        state: 'missed',
        initiatorUserId: '33333333-3333-4333-8333-333333333333',
        initiatorName: 'Alice',
        answeredAt: null,
        endedAt: null,
        endReason: 'timeout',
      }),
      call({
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        state: 'declined',
        initiatorUserId: '33333333-3333-4333-8333-333333333333',
        initiatorName: 'Alice',
        answeredAt: null,
        endedAt: '2026-12-03T20:00:03.000Z',
        endReason: 'declined',
      }),
    ]);

    renderPanel();
    await waitFor(() => expect(screen.getByTestId('call-history-list')).toBeTruthy());

    const items = screen.getAllByTestId('call-history-item');
    expect(items).toHaveLength(3);
    expect(items[0]?.getAttribute('data-direction')).toBe('outgoing');
    expect(items[0]?.getAttribute('data-status')).toBe('answered');
    expect(items[0]?.textContent).toContain('Angenommen');
    expect(items[0]?.textContent).toContain('Ausgehend');
    expect(screen.getAllByTestId('call-history-duration')[0]?.textContent).toBe('1:05');

    expect(items[1]?.getAttribute('data-status')).toBe('missed');
    expect(items[1]?.textContent).toContain('Verpasst');
    expect(items[1]?.textContent).toContain('Eingehend');
    expect(screen.getAllByTestId('call-history-duration')[1]?.textContent).toBe('—');

    expect(items[2]?.getAttribute('data-status')).toBe('declined');
    expect(items[2]?.textContent).toContain('Abgelehnt');
  });

  it('Klick öffnet die Konversation, Zurückrufen startet einen Anruf', async () => {
    mocks.callHistory.mockResolvedValueOnce([call()]);
    const onOpen = vi.fn();
    const onRedial = vi.fn();
    renderPanel({ onOpen, onRedial });

    await waitFor(() => expect(screen.getByTestId('call-history-item')).toBeTruthy());
    fireEvent.click(screen.getByText('Team'));
    expect(onOpen).toHaveBeenCalledWith(CONVERSATION_ID);

    fireEvent.click(screen.getByTestId('call-history-redial'));
    expect(onRedial).toHaveBeenCalledWith(CONVERSATION_ID);
  });

  it('„Mehr laden" nutzt before und hängt ältere Anrufe an', async () => {
    const firstPage = Array.from({ length: 50 }, (_, index) =>
      call({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        startedAt: new Date(Date.parse('2026-12-03T20:00:00.000Z') - index * 60_000).toISOString(),
      }),
    );
    const older = call({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      startedAt: '2026-12-01T10:00:00.000Z',
    });
    mocks.callHistory.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([older]);

    renderPanel();
    await waitFor(() => expect(screen.getAllByTestId('call-history-item')).toHaveLength(50));

    fireEvent.click(screen.getByTestId('call-history-load-more'));
    await waitFor(() => expect(screen.getAllByTestId('call-history-item')).toHaveLength(51));
    expect(mocks.callHistory).toHaveBeenLastCalledWith({
      limit: 50,
      before: firstPage[49]?.startedAt,
    });
  });

  it('zeigt einen Fehler, wenn die Historie nicht geladen werden kann', async () => {
    mocks.callHistory.mockRejectedValueOnce(new Error('Server nicht erreichbar.'));
    renderPanel();
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('Server nicht erreichbar.'),
    );
  });
});
