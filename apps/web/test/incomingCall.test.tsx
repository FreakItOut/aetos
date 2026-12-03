// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CallSummary, WsServerMessage } from '@nexus/protocol';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => {
  const state = {
    listener: null as ((message: WsServerMessage) => void) | null,
  };
  return {
    connect: vi.fn(),
    rtcToken: vi.fn(),
    loadCallModules: vi.fn(),
    listConversations: vi.fn(),
    conversationDevices: vi.fn(),
    sendMessage: vi.fn(),
    getCallKey: vi.fn(),
    encryptCallKey: vi.fn(),
    clearCallKeys: vi.fn(),
    commitCallKey: vi.fn(),
    broadcastCallKey: vi.fn(),
    answerCall: vi.fn(),
    declineCall: vi.fn(),
    inviteCall: vi.fn(),
    endCall: vi.fn(),
    callHistory: vi.fn(),
    selectConversation: vi.fn(),
    auth: { profile: { user: { id: 'me' } } as { user: { id: string } } | null },
    conversations: [] as unknown[],
    state,
    subscribeEvents: vi.fn((listener: (message: WsServerMessage) => void) => {
      state.listener = listener;
      return () => undefined;
    }),
  };
});

const ROOM_EVENTS = {
  ParticipantConnected: 'participantConnected',
  ParticipantDisconnected: 'participantDisconnected',
  ActiveSpeakersChanged: 'activeSpeakersChanged',
  TrackSubscribed: 'trackSubscribed',
  TrackUnsubscribed: 'trackUnsubscribed',
  LocalTrackUnpublished: 'localTrackUnpublished',
};

vi.mock('../src/call/callModules', () => ({
  loadCallModules: mocks.loadCallModules,
}));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    rtcToken: mocks.rtcToken,
    listConversations: mocks.listConversations,
    conversationDevices: mocks.conversationDevices,
    sendMessage: mocks.sendMessage,
    answerCall: mocks.answerCall,
    declineCall: mocks.declineCall,
    inviteCall: mocks.inviteCall,
    endCall: mocks.endCall,
    callHistory: mocks.callHistory,
  },
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({
    e2ee: {
      getCallKey: mocks.getCallKey,
      encryptCallKey: mocks.encryptCallKey,
      clearCallKeys: mocks.clearCallKeys,
      commitCallKey: mocks.commitCallKey,
      broadcastCallKey: mocks.broadcastCallKey,
    },
  }),
}));

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ profile: mocks.auth.profile }),
}));

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    conversations: mocks.conversations,
    subscribeEvents: mocks.subscribeEvents,
    selectConversation: mocks.selectConversation,
  }),
}));

import { IncomingCallCard } from '../src/call/IncomingCallCard';
import { useCall } from '../src/call/useCall';

function call(overrides: Partial<CallSummary> = {}): CallSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    conversationId: '22222222-2222-4222-8222-222222222222',
    state: 'ringing',
    initiatorUserId: '33333333-3333-4333-8333-333333333333',
    initiatorName: 'Alice',
    startedAt: new Date().toISOString(),
    answeredAt: null,
    endedAt: null,
    endReason: null,
    ...overrides,
  };
}

function makeSession(): Record<string, unknown> {
  return {
    participants: vi.fn(() => [{ identity: 'me', name: 'Me', isSpeaking: false }]),
    on: vi.fn(() => () => undefined),
    setMicEnabled: vi.fn().mockResolvedValue(undefined),
    setScreenShare: vi.fn().mockResolvedValue(undefined),
    setE2EEKey: vi.fn().mockResolvedValue(undefined),
    e2eeEnabled: true,
    screenShareEncrypted: false,
    disconnect: vi.fn().mockResolvedValue(undefined),
    room: {
      remoteParticipants: new Map(),
      on: vi.fn(),
      off: vi.fn(),
      getActiveDevice: vi.fn(() => undefined),
      switchActiveDevice: vi.fn().mockResolvedValue(true),
    },
  };
}

function Harness(): ReactNode {
  const callState = useCall();
  return (
    <div>
      <span data-testid="call-status">{callState.status}</span>
      <span data-testid="call-notice">{callState.notice ?? ''}</span>
      <span data-testid="outgoing">{callState.outgoingCall?.call.id ?? ''}</span>
      <span data-testid="can-end-all">{callState.canEndCallForAll ? 'yes' : 'no'}</span>
      {callState.canEndCallForAll ? (
        <button type="button" data-testid="end-for-all" onClick={() => void callState.endCallForAll()}>
          Für alle beenden
        </button>
      ) : null}
      <button
        type="button"
        data-testid="start-outgoing"
        onClick={() => void callState.startOutgoingCall(call().conversationId)}
      >
        Anrufen
      </button>
      <button type="button" data-testid="leave-call" onClick={() => void callState.endCall()}>
        Verlassen
      </button>
      {callState.incomingCall !== null ? (
        <IncomingCallCard
          incoming={callState.incomingCall}
          remainingMs={callState.incomingRemainingMs}
          muted={callState.ringtoneMuted}
          busy={callState.status !== 'idle' && callState.status !== 'error'}
          onAccept={() => void callState.acceptIncomingCall()}
          onDecline={(busy) => void callState.declineIncomingCall({ busy })}
          onToggleMute={callState.toggleRingtoneMuted}
        />
      ) : null}
    </div>
  );
}

function emit(message: WsServerMessage): void {
  act(() => {
    mocks.state.listener?.(message);
  });
}

let activeSession: ReturnType<typeof makeSession>;

beforeEach(() => {
  mocks.state.listener = null;
  mocks.subscribeEvents.mockClear();
  mocks.selectConversation.mockClear();
  mocks.answerCall.mockReset().mockResolvedValue(call({ state: 'active' }));
  mocks.declineCall.mockReset().mockResolvedValue(call({ state: 'declined' }));
  mocks.inviteCall
    .mockReset()
    .mockResolvedValue(call({ state: 'ringing', initiatorUserId: 'me', initiatorName: 'Ich' }));
  mocks.endCall.mockReset().mockResolvedValue(call({ state: 'ended' }));
  mocks.callHistory.mockReset().mockResolvedValue([]);
  mocks.rtcToken.mockReset().mockResolvedValue({
    token: 'jwt',
    url: 'ws://localhost:7880',
    roomName: 'room',
    expiresAt: new Date().toISOString(),
  });
  mocks.listConversations.mockReset().mockResolvedValue([
    {
      id: call().conversationId,
      kind: 'dm',
      title: null,
      keyEpoch: 0,
      createdAt: new Date().toISOString(),
      members: [{ userId: 'me', displayName: 'Ich' }],
    },
  ]);
  mocks.conversationDevices.mockReset().mockResolvedValue([
    { userId: 'me', deviceId: 'device-1', name: 'Test' },
  ]);
  mocks.getCallKey.mockReset().mockReturnValue({
    key: 'call-key',
    ownerUserId: 'me',
    expiresAt: Date.now() + 60_000,
    rotation: 0,
  });
  mocks.clearCallKeys.mockReset().mockResolvedValue(undefined);
  mocks.commitCallKey.mockReset();
  mocks.broadcastCallKey.mockReset().mockResolvedValue({ requests: [] });
  mocks.conversations = [
    {
      id: call().conversationId,
      kind: 'dm',
      title: null,
      keyEpoch: 0,
      createdAt: new Date().toISOString(),
      members: [
        { userId: 'me', displayName: 'Ich' },
        { userId: '33333333-3333-4333-8333-333333333333', displayName: 'Alice' },
      ],
    },
  ];
  mocks.loadCallModules.mockResolvedValue({
    CallSession: { connect: mocks.connect },
    livekit: { RoomEvent: ROOM_EVENTS },
  });
  activeSession = makeSession();
  mocks.connect.mockReset().mockResolvedValue(activeSession);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Eingehender Anruf (WS call.invite)', () => {
  it('zeigt die Klingel-UI mit Anrufer, Konversation und Countdown', () => {
    render(<Harness />);
    emit({ type: 'call.invite', call: call() });

    const card = screen.getByTestId('incoming-call');
    expect(card.getAttribute('role')).toBe('alertdialog');
    expect(card.textContent).toContain('Alice');
    expect(card.textContent).toContain('Alice'); // Konversationstitel = DM-Partner
    expect(screen.getByTestId('incoming-countdown').textContent).toMatch(/Klingelt noch \d+ s/);
    expect(screen.getByTestId('incoming-accept')).toBeTruthy();
    expect(screen.getByTestId('incoming-decline')).toBeTruthy();
  });

  it('Annehmen ruft answerCall und startet die Medienverbindung', async () => {
    render(<Harness />);
    emit({ type: 'call.invite', call: call() });
    fireEvent.click(screen.getByTestId('incoming-accept'));

    await waitFor(() => expect(mocks.answerCall).toHaveBeenCalledWith(call().id));
    await waitFor(() => expect(mocks.rtcToken).toHaveBeenCalledWith(call().conversationId));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('active'));
    expect(screen.queryByTestId('incoming-call')).toBeNull();
    expect(mocks.selectConversation).toHaveBeenCalledWith(call().conversationId);
  });

  it('Ablehnen ruft declineCall und entfernt die Karte', async () => {
    render(<Harness />);
    emit({ type: 'call.invite', call: call() });
    fireEvent.click(screen.getByTestId('incoming-decline'));

    await waitFor(() => expect(mocks.declineCall).toHaveBeenCalledWith(call().id));
    await waitFor(() => expect(screen.queryByTestId('incoming-call')).toBeNull());
  });

  it('nach 60 s Timeout verschwindet die Karte ohne Serveraufruf', () => {
    vi.useFakeTimers();
    const startedAt = new Date(Date.now() - 59_500).toISOString();
    render(<Harness />);
    emit({ type: 'call.invite', call: call({ startedAt }) });
    expect(screen.getByTestId('incoming-call')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(2_000);
    });

    expect(screen.queryByTestId('incoming-call')).toBeNull();
    expect(mocks.declineCall).not.toHaveBeenCalled();
  });

  it('während eines Calls wird „Besetzt" angeboten und abgelehnt', async () => {
    render(<Harness />);
    emit({ type: 'call.invite', call: call() });
    fireEvent.click(screen.getByTestId('incoming-accept'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('active'));

    const second = call({
      id: '44444444-4444-4444-8444-444444444444',
      initiatorUserId: '55555555-5555-4555-8555-555555555555',
      initiatorName: 'Bob',
    });
    emit({ type: 'call.invite', call: second });

    const busy = screen.getByTestId('incoming-busy');
    expect(busy.textContent).toContain('Besetzt');
    fireEvent.click(busy);
    await waitFor(() => expect(mocks.declineCall).toHaveBeenCalledWith(second.id));
  });
});

describe('Ausgehender Anruf', () => {
  it('sendet zuerst invite, zeigt „Klingelt" und startet Medien bei active', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('start-outgoing'));

    await waitFor(() => expect(mocks.inviteCall).toHaveBeenCalledWith(call().conversationId));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('ringing'));
    expect(screen.getByTestId('outgoing').textContent).toBe(call().id);

    emit({
      type: 'call.updated',
      call: call({ state: 'active', initiatorUserId: 'me', initiatorName: 'Ich' }),
    });

    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('active'));
    expect(mocks.rtcToken).toHaveBeenCalledWith(call().conversationId);
  });

  it('bei declined wird lokal beendet und ein kurzer Hinweis angezeigt', async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('start-outgoing'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('ringing'));

    emit({
      type: 'call.updated',
      call: call({
        state: 'declined',
        initiatorUserId: 'me',
        initiatorName: 'Ich',
        endedAt: new Date().toISOString(),
        endReason: 'declined',
      }),
    });

    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(screen.getByTestId('call-notice').textContent).toContain('Anruf abgelehnt');
    expect(screen.getByTestId('outgoing').textContent).toBe('');
    expect(mocks.rtcToken).not.toHaveBeenCalled();
  });
});

describe('Verlassen: 1:1 vs. Gruppe', () => {
  async function joinActiveCall(): Promise<void> {
    render(<Harness />);
    emit({ type: 'call.invite', call: call() });
    fireEvent.click(screen.getByTestId('incoming-accept'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('active'));
  }

  function useGroupConversation(): void {
    mocks.conversations = [
      {
        id: call().conversationId,
        kind: 'group',
        title: 'Team',
        keyEpoch: 0,
        createdAt: new Date().toISOString(),
        members: [
          { userId: 'me', displayName: 'Ich' },
          { userId: '33333333-3333-4333-8333-333333333333', displayName: 'Alice' },
        ],
      },
    ];
  }

  function addRemoteParticipant(): void {
    const room = activeSession.room as { remoteParticipants: Map<string, unknown> };
    room.remoteParticipants.set('alice:device-1', {});
  }

  it('1:1: Verlassen beendet den Anruf über die API', async () => {
    await joinActiveCall();

    fireEvent.click(screen.getByTestId('leave-call'));

    await waitFor(() => expect(mocks.endCall).toHaveBeenCalledWith(call().id, 'ended'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(activeSession.disconnect).toHaveBeenCalled();
  });

  it('Gruppe mit verbleibendem Teilnehmer: nur lokal, kein API-end', async () => {
    useGroupConversation();
    await joinActiveCall();
    addRemoteParticipant();

    fireEvent.click(screen.getByTestId('leave-call'));

    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(mocks.endCall).not.toHaveBeenCalled();
    expect(activeSession.disconnect).toHaveBeenCalled();
  });

  it('Gruppe als letzter Teilnehmer: räumt den Call per API-end auf', async () => {
    useGroupConversation();
    await joinActiveCall();

    fireEvent.click(screen.getByTestId('leave-call'));

    await waitFor(() => expect(mocks.endCall).toHaveBeenCalledWith(call().id, 'ended'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(activeSession.disconnect).toHaveBeenCalled();
  });

  it('„Für alle beenden“: nur Gruppen-Initiator, ruft API-end', async () => {
    useGroupConversation();
    mocks.answerCall.mockResolvedValue(
      call({ state: 'active', initiatorUserId: 'me', initiatorName: 'Ich' }),
    );
    await joinActiveCall();

    expect(screen.getByTestId('can-end-all').textContent).toBe('yes');
    fireEvent.click(screen.getByTestId('end-for-all'));

    await waitFor(() => expect(mocks.endCall).toHaveBeenCalledWith(call().id, 'ended'));
    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(mocks.endCall).toHaveBeenCalledTimes(1);
  });

  it('„Für alle beenden“ ist für Nicht-Initiator in Gruppen unsichtbar', async () => {
    useGroupConversation();
    await joinActiveCall();
    expect(screen.getByTestId('can-end-all').textContent).toBe('no');
    expect(screen.queryByTestId('end-for-all')).toBeNull();
  });

  it('„Für alle beenden“ ist in 1:1-Anrufen unsichtbar', async () => {
    mocks.answerCall.mockResolvedValue(
      call({ state: 'active', initiatorUserId: 'me', initiatorName: 'Ich' }),
    );
    await joinActiveCall();
    expect(screen.getByTestId('can-end-all').textContent).toBe('no');
    expect(screen.queryByTestId('end-for-all')).toBeNull();
  });

  it('call.ended vom Server schließt den lokalen Call weiterhin', async () => {
    await joinActiveCall();

    emit({ type: 'call.ended', callId: call().id, reason: 'ended' });

    await waitFor(() => expect(screen.getByTestId('call-status').textContent).toBe('idle'));
    expect(activeSession.disconnect).toHaveBeenCalled();
    // Server hat bereits beendet — kein zusätzliches API-end nötig.
    expect(mocks.endCall).not.toHaveBeenCalled();
    expect(screen.getByTestId('call-notice').textContent).toContain('Anruf beendet');
  });
});
