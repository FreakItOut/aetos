// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { CallSummary, WsServerMessage } from '@nexus/protocol';
import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => {
  const state = {
    listener: null as ((message: WsServerMessage) => void) | null,
    swListeners: new Set<(event: MessageEvent) => void>(),
  };
  return {
    state,
    connect: vi.fn(),
    rtcToken: vi.fn(),
    loadCallModules: vi.fn(),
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

vi.mock('../src/call/callModules', () => ({ loadCallModules: mocks.loadCallModules }));

vi.mock('../src/lib/client', () => ({
  apiClient: {
    rtcToken: mocks.rtcToken,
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
  useAuth: () => ({ profile: { user: { id: 'me' } } }),
}));

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({
    conversations: [
      {
        id: call().conversationId,
        kind: 'dm',
        title: null,
        keyEpoch: 0,
        createdAt: new Date().toISOString(),
        members: [{ userId: 'me', displayName: 'Ich' }],
      },
    ],
    subscribeEvents: mocks.subscribeEvents,
    selectConversation: mocks.selectConversation,
  }),
}));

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
      <span data-testid="incoming-id">{callState.incomingCall?.call.id ?? ''}</span>
    </div>
  );
}

/** Simuliert eine SW-Nachricht an `navigator.serviceWorker`. */
function emitServiceWorkerMessage(data: unknown): void {
  act(() => {
    for (const listener of mocks.state.swListeners) {
      listener({ data } as MessageEvent);
    }
  });
}

beforeEach(() => {
  mocks.state.listener = null;
  mocks.state.swListeners.clear();
  mocks.subscribeEvents.mockClear();
  mocks.selectConversation.mockClear();
  mocks.answerCall.mockReset().mockResolvedValue(call({ state: 'active' }));
  mocks.declineCall.mockReset().mockResolvedValue(call({ state: 'declined' }));
  mocks.inviteCall.mockReset().mockResolvedValue(call({ state: 'ringing' }));
  mocks.endCall.mockReset().mockResolvedValue(call({ state: 'ended' }));
  mocks.callHistory.mockReset().mockResolvedValue([]);
  mocks.rtcToken.mockReset().mockResolvedValue({
    token: 'jwt',
    url: 'ws://localhost:7880',
    roomName: 'room',
    expiresAt: new Date().toISOString(),
  });
  mocks.conversationDevices
    .mockReset()
    .mockResolvedValue([{ userId: 'me', deviceId: 'device-1', name: 'Test' }]);
  mocks.getCallKey.mockReset().mockReturnValue({
    key: 'call-key',
    ownerUserId: 'me',
    expiresAt: Date.now() + 60_000,
    rotation: 0,
  });
  mocks.clearCallKeys.mockReset().mockResolvedValue(undefined);
  mocks.commitCallKey.mockReset();
  mocks.broadcastCallKey.mockReset().mockResolvedValue({ requests: [] });
  mocks.loadCallModules.mockResolvedValue({
    CallSession: { connect: mocks.connect.mockReset().mockResolvedValue(makeSession()) },
    livekit: { RoomEvent: ROOM_EVENTS },
  });

  // Minimaler Service-Worker, nur für message-Events.
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      addEventListener: (type: string, listener: (event: MessageEvent) => void) => {
        if (type === 'message') mocks.state.swListeners.add(listener);
      },
      removeEventListener: (type: string, listener: (event: MessageEvent) => void) => {
        if (type === 'message') mocks.state.swListeners.delete(listener);
      },
    },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Benachrichtigungs-Aktionen für Anrufe', () => {
  it('accept aus der Benachrichtigung nimmt den klingelnden Anruf an', async () => {
    render(<Harness />);
    act(() => {
      mocks.state.listener?.({ type: 'call.invite', call: call() });
    });
    await waitFor(() => expect(screen.getByTestId('incoming-id').textContent).toBe(call().id));

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'call', callId: call().id, conversationId: call().conversationId },
    });

    await waitFor(() => expect(mocks.answerCall).toHaveBeenCalledWith(call().id));
    // Medienverbindung ist hier nicht gemockt; entscheidend ist die richtige API-Aktion.
    expect(mocks.selectConversation).toHaveBeenCalledWith(call().conversationId);
  });

  it('decline aus der Benachrichtigung lehnt den klingelnden Anruf ab', async () => {
    render(<Harness />);
    act(() => {
      mocks.state.listener?.({ type: 'call.invite', call: call() });
    });
    await waitFor(() => expect(screen.getByTestId('incoming-id').textContent).toBe(call().id));

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'decline',
      data: { type: 'call', callId: call().id, conversationId: call().conversationId },
    });

    await waitFor(() => expect(mocks.declineCall).toHaveBeenCalledWith(call().id));
    await waitFor(() => expect(screen.getByTestId('incoming-id').textContent).toBe(''));
  });

  it('decline ohne lokale Klingel-UI ruft declineCall direkt auf', async () => {
    render(<Harness />);

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'decline',
      data: { type: 'call', callId: 'call-remote', conversationId: call().conversationId },
    });

    await waitFor(() => expect(mocks.declineCall).toHaveBeenCalledWith('call-remote'));
  });

  it('Aktionen für Nachrichten werden hier ignoriert', async () => {
    render(<Harness />);

    emitServiceWorkerMessage({
      type: 'notification-action',
      action: 'accept',
      data: { type: 'message', conversationId: call().conversationId },
    });

    await Promise.resolve();
    expect(mocks.answerCall).not.toHaveBeenCalled();
  });
});
