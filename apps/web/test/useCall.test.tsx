// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { flushAsync, waitForAssertion } from './helpers/timing';

const mocks = vi.hoisted(() => ({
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
  auth: { profile: null as { user: { id: string } } | null },
  conversations: [] as unknown[],
  e2eeState: {
    instance: null as {
      getCallKey: ReturnType<typeof vi.fn>;
      encryptCallKey: ReturnType<typeof vi.fn>;
      clearCallKeys: ReturnType<typeof vi.fn>;
      commitCallKey: ReturnType<typeof vi.fn>;
      broadcastCallKey: ReturnType<typeof vi.fn>;
    } | null,
  },
}));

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

vi.mock('../src/call/callState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/call/callState')>();
  // Settle/Grace/Intervall im Test auf 0/klein (pure Logik wird separat getestet).
  return {
    ...actual,
    CALL_KEY_SETTLE_MS: 0,
    CALL_KEY_OWNER_WAIT_MS: 60,
    CALL_KEY_POLL_INTERVAL_MS: 10,
    KEY_WATCH_INTERVAL_MS: 10,
    SFRAME_ACTIVATION_TIMEOUT_MS: 50,
    SFRAME_POLL_INTERVAL_MS: 10,
    // Rang-Wait im Hook-Test kurz halten (pure Deckel-Tests separat).
    callKeyWaitPlan: (ids: readonly string[], userId: string) => {
      const plan = actual.callKeyWaitPlan(ids, userId);
      return { rank: plan.rank, waitMs: Math.min(plan.rank * 60, 500) };
    },
  };
});

vi.mock('../src/lib/client', () => ({
  apiClient: {
    rtcToken: mocks.rtcToken,
    listConversations: mocks.listConversations,
    conversationDevices: mocks.conversationDevices,
    sendMessage: mocks.sendMessage,
  },
}));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: mocks.e2eeState.instance }),
}));

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({ profile: mocks.auth.profile }),
}));

vi.mock('../src/hooks/useChat', () => ({
  useChat: () => ({ conversations: mocks.conversations }),
}));

import { canStartCall } from '../src/call/callState';
import { useCall } from '../src/call/useCall';

interface FakeSession {
  participants: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  setMicEnabled: ReturnType<typeof vi.fn>;
  setScreenShare: ReturnType<typeof vi.fn>;
  setE2EEKey: ReturnType<typeof vi.fn>;
  e2eeEnabled: boolean;
  screenShareEncrypted: boolean;
  disconnect: ReturnType<typeof vi.fn>;
  room: {
    remoteParticipants: Map<string, unknown>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    getActiveDevice: ReturnType<typeof vi.fn>;
    switchActiveDevice: ReturnType<typeof vi.fn>;
  };
  roomHandlers: Map<string, (...args: unknown[]) => void>;
  handlers: Map<string, (payload: unknown) => void>;
}

function makeSession(): FakeSession {
  const handlers = new Map<string, (payload: unknown) => void>();
  const roomHandlers = new Map<string, (...args: unknown[]) => void>();
  return {
    participants: vi.fn(() => [{ identity: 'me', name: 'Me', isSpeaking: false }]),
    on: vi.fn((event: string, cb: (payload: unknown) => void) => {
      handlers.set(event, cb);
      return () => undefined;
    }),
    setMicEnabled: vi.fn().mockResolvedValue(undefined),
    setScreenShare: vi.fn().mockResolvedValue(undefined),
    setE2EEKey: vi.fn().mockResolvedValue(undefined),
    e2eeEnabled: true,
    screenShareEncrypted: false,
    disconnect: vi.fn().mockResolvedValue(undefined),
    room: {
      remoteParticipants: new Map<string, unknown>(),
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        roomHandlers.set(event, handler);
      }),
      off: vi.fn(),
      getActiveDevice: vi.fn(() => undefined),
      switchActiveDevice: vi.fn().mockResolvedValue(true),
    },
    roomHandlers,
    handlers,
  };
}

function tokenResponse(): { token: string; url: string; roomName: string; expiresAt: string } {
  return { token: 'jwt', url: 'ws://localhost:7880', roomName: 'conv', expiresAt: new Date().toISOString() };
}

beforeEach(() => {
  mocks.loadCallModules.mockResolvedValue({
    CallSession: { connect: mocks.connect },
    livekit: { RoomEvent: ROOM_EVENTS },
  });
  mocks.auth.profile = { user: { id: 'me' } };
  mocks.conversations = [{ id: 'conv', kind: 'dm', keyEpoch: 0 }];
  mocks.e2eeState.instance = {
    getCallKey: mocks.getCallKey,
    encryptCallKey: mocks.encryptCallKey,
    clearCallKeys: mocks.clearCallKeys,
    commitCallKey: mocks.commitCallKey,
    broadcastCallKey: mocks.broadcastCallKey,
  };
  mocks.getCallKey.mockReturnValue(null);
  mocks.encryptCallKey.mockResolvedValue({
    callKey: { key: 'call-key', epoch: 0, ownerUserId: 'me', expiresAt: Date.now() + 60_000 },
    requests: [{ clientId: 'keyreq' }],
  });
  mocks.clearCallKeys.mockResolvedValue(undefined);
  mocks.commitCallKey.mockReturnValue(undefined);
  mocks.broadcastCallKey.mockResolvedValue({ requests: [] });
  mocks.listConversations.mockResolvedValue([{ id: 'conv', kind: 'dm', keyEpoch: 0 }]);
  mocks.conversationDevices.mockResolvedValue([]);
  mocks.sendMessage.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('P1: Ghost-Call verhindern (Generations-Guard)', () => {
  it('Ende während `connect` → Session wird entsorgt, kein Mic, Status idle', async () => {
    const session = makeSession();
    let resolveConnect: ((value: FakeSession) => void) | null = null;
    mocks.connect.mockReturnValue(new Promise<FakeSession>((resolve) => (resolveConnect = resolve)));
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    let start: Promise<void> | undefined;
    await act(async () => {
      start = result.current.startCall('conv');
      await waitForAssertion(() => expect(mocks.connect).toHaveBeenCalledTimes(1));
    });
    expect(result.current.status).toBe('connecting');

    await act(async () => {
      await result.current.endCall();
    });
    await act(async () => {
      resolveConnect?.(session);
      await start;
    });

    expect(session.disconnect).toHaveBeenCalledTimes(1);
    expect(session.setMicEnabled).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('Ende während `rtcToken` → gar kein Connect, Status idle', async () => {
    let resolveToken: ((value: unknown) => void) | null = null;
    mocks.rtcToken.mockReturnValue(new Promise((resolve) => (resolveToken = resolve)));

    const { result } = renderHook(() => useCall());
    let start: Promise<void> | undefined;
    await act(async () => {
      start = result.current.startCall('conv');
    });
    await act(async () => {
      await result.current.endCall();
    });
    await act(async () => {
      resolveToken?.(tokenResponse());
      await start;
    });

    expect(mocks.connect).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });
});

describe('P2-A: Dynamic-Import-Fehler', () => {
  it('Chunk-Ladefehler → Status error (kein hängendes connecting), Retry möglich', async () => {
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.loadCallModules.mockRejectedValueOnce(new Error('chunk load failed'));

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('Sprachmodul konnte nicht geladen werden. Bitte neu laden.');
    expect(canStartCall(result.current.status, 'conv')).toBe(true);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});

function key(keyValue: string, ownerUserId = 'me') {
  return { key: keyValue, epoch: 0, ownerUserId, expiresAt: Date.now() + 60_000, rotation: 0 };
}

describe('SFrame-Call-Key-Aushandlung', () => {
  it('Start: clear → encrypt → send → commit → settle → connect mit Key; sframe aus e2eeEnabled', async () => {
    const session = makeSession();
    session.e2eeEnabled = true;
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.status).toBe('active');
    expect(result.current.sframe).toBe(true);
    // Kein globales Clear während der Aushandlung (Clear-Race).
    expect(mocks.clearCallKeys).not.toHaveBeenCalled();
    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1);
    expect(mocks.encryptCallKey).toHaveBeenCalledWith(expect.objectContaining({ rotation: 0 }));
    expect(mocks.sendMessage).toHaveBeenCalledWith('conv', { clientId: 'keyreq' });
    expect(mocks.commitCallKey).toHaveBeenCalledWith('conv', expect.objectContaining({ key: 'call-key', rotation: 0 }));

    const args = mocks.connect.mock.calls[0]?.[0] as { e2ee?: { key: string; workerUrl: string } };
    expect(args.e2ee?.key).toBe('call-key');
    expect(typeof args.e2ee?.workerUrl).toBe('string');
  });

  it('Rang 1 wartet auf den Owner-Key und adoptiert ihn (kein Create/Send)', async () => {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.conversationDevices.mockResolvedValue([{ userId: 'aaa' }, { userId: 'me' }]);
    const peer = { key: 'peer-key', ownerUserId: 'aaa', expiresAt: Date.now() + 60_000 };
    // Erste Abfrage (existing) leer, danach liefert der Rank-Wait den Key.
    mocks.getCallKey.mockReturnValueOnce(null).mockReturnValue(peer);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(mocks.encryptCallKey).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    const args = mocks.connect.mock.calls[0]?.[0] as { e2ee?: { key: string } };
    expect(args.e2ee?.key).toBe('peer-key');
  });

  it('Rang 1 ohne Owner-Key → nach dem Wait selbst erzeugen', async () => {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.conversationDevices.mockResolvedValue([{ userId: 'aaa' }, { userId: 'me' }]);
    mocks.getCallKey.mockReturnValue(null);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1);
    const args = mocks.connect.mock.calls[0]?.[0] as { e2ee?: { key: string } };
    expect(args.e2ee?.key).toBe('call-key');
  });

  it('endCall während des Rank-Wait → kein Connect', async () => {
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.conversationDevices.mockResolvedValue([{ userId: 'aaa' }, { userId: 'me' }]);
    mocks.getCallKey.mockReturnValue(null);

    const { result } = renderHook(() => useCall());
    let start: Promise<void> | undefined;
    await act(async () => {
      start = result.current.startCall('conv');
      await waitForAssertion(() => expect(mocks.conversationDevices).toHaveBeenCalled());
    });
    await act(async () => {
      await result.current.endCall();
    });
    await act(async () => {
      await start;
    });

    expect(mocks.connect).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });

  it('Late-Join/Start mit vorhandenem Key → kein Create/Send/Commit, Connect mit bestehendem Key', async () => {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    // Key wurde bereits über die Control-Historie verteilt (niedriger Owner).
    mocks.getCallKey.mockReturnValue({ key: 'peer-key', ownerUserId: 'aaa', expiresAt: Date.now() + 60_000 });

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(mocks.clearCallKeys).not.toHaveBeenCalled();
    expect(mocks.encryptCallKey).not.toHaveBeenCalled();
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.commitCallKey).not.toHaveBeenCalled();
    const args = mocks.connect.mock.calls[0]?.[0] as { e2ee?: { key: string } };
    expect(args.e2ee?.key).toBe('peer-key');
    expect(result.current.sframe).toBe(true);
  });

  it('sframe folgt e2eeEnabled (false, wenn LiveKit SFrame nicht aktiv meldet)', async () => {
    const session = makeSession();
    session.e2eeEnabled = false;
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.status).toBe('active');
    expect(result.current.sframe).toBe(false);
  });

  it('Sendefehler: kein Commit, kein Connect, sichtbarer Fehler', async () => {
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.sendMessage.mockRejectedValueOnce(new Error('send failed'));

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toMatch(/Callschlüssel konnte nicht zugestellt werden/);
    expect(mocks.commitCallKey).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(result.current.sframe).toBe(false);
  });

  it('E2EE gesperrt → verständlicher Fehler, kein Connect', async () => {
    mocks.e2eeState.instance = null;
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('Chat entsperren, um verschlüsselt zu telefonieren.');
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it('Abbruch während der Aushandlung (endCall) → kein Connect', async () => {
    let resolveList: ((value: unknown) => void) | null = null;
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.listConversations.mockReturnValue(new Promise((resolve) => (resolveList = resolve)));

    const { result } = renderHook(() => useCall());
    let start: Promise<void> | undefined;
    await act(async () => {
      start = result.current.startCall('conv');
      await waitForAssertion(() => expect(mocks.listConversations).toHaveBeenCalledTimes(1));
    });

    await act(async () => {
      await result.current.endCall();
    });
    await act(async () => {
      resolveList?.([{ id: 'conv', kind: 'dm', keyEpoch: 0 }]);
      await start;
    });

    expect(mocks.connect).not.toHaveBeenCalled();
    expect(result.current.status).toBe('idle');
  });
});

describe('SFrame-Rekey & Key-Watch', () => {
  async function startActive(ownerUserId = 'me') {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.encryptCallKey.mockReset();
    mocks.encryptCallKey
      .mockResolvedValueOnce({ callKey: key('call-key', ownerUserId), requests: [{ clientId: 'k1' }] })
      .mockResolvedValueOnce({ callKey: key('rekey-key'), requests: [{ clientId: 'k2' }] });

    const hook = renderHook(() => useCall());
    await act(async () => {
      await hook.result.current.startCall('conv');
    });
    return { session, result: hook.result, rerender: hook.rerender };
  }

  it('Owner verlässt den Call → genau ein Rekey + setE2EEKey', async () => {
    const { session, result } = await startActive('aaa');
    const onDisconnected = session.roomHandlers.get('participantDisconnected');
    expect(onDisconnected).toBeDefined();

    await act(async () => {
      onDisconnected?.({ identity: 'aaa:device-1' });
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 1));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(2);
    expect(mocks.encryptCallKey).toHaveBeenLastCalledWith(expect.objectContaining({ rotation: 1 }));
    expect(mocks.commitCallKey).toHaveBeenCalledTimes(2);
    expect(mocks.commitCallKey).toHaveBeenLastCalledWith('conv', expect.objectContaining({ rotation: 1 }));
    expect(mocks.sendMessage).toHaveBeenCalledWith('conv', { clientId: 'k2' });
    expect(result.current.sframe).toBe(true);
    // Auch beim Rekey kein globales Clear (Clear-Race).
    expect(mocks.clearCallKeys).not.toHaveBeenCalled();
  });

  it('Owner-Leave mit Identity ohne Device-Suffix → Rekey (Robustheit)', async () => {
    const { session } = await startActive('aaa');
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'aaa' });
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 1));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(2);
  });

  it('Rekey-Election: niedrigster verbleibender Rang erzeugt Rotation+1', async () => {
    const { session } = await startActive('owner');
    // Verbliebene: lokaler Nutzer (niedrigster Rang) + anderer.
    session.participants = vi.fn(() => [{ identity: 'me:device-1' }, { identity: 'zzz:device-2' }]);
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'owner:device-0' });
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 1));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(2);
    expect(mocks.encryptCallKey).toHaveBeenLastCalledWith(expect.objectContaining({ rotation: 1 }));
  });

  it('Rekey-Election: höherer Rang wartet und adoptiert den Key (kein Create)', async () => {
    const { session } = await startActive('owner');
    session.participants = vi.fn(() => [{ identity: 'aaa:device-1' }, { identity: 'me:device-2' }]);
    let stored: unknown = null;
    mocks.getCallKey.mockImplementation(() => stored);
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'owner:device-0' });
      // Niedrigerer Rang hat Rotation 1 erzeugt.
      stored = { key: 'peer-key', ownerUserId: 'aaa', expiresAt: Date.now() + 60_000, rotation: 1 };
    });
    await act(async () => {
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('peer-key', 1));
    });

    // Kein eigener Create/Send, Rotation übernommen.
    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1);
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('Rekey-Election: höherer Rang ohne Key erzeugt nach Timeout selbst', async () => {
    const { session } = await startActive('owner');
    session.participants = vi.fn(() => [{ identity: 'aaa:device-1' }, { identity: 'me:device-2' }]);
    mocks.getCallKey.mockReturnValue(null);
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'owner:device-0' });
    });
    await act(async () => {
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 1));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(2);
    expect(mocks.encryptCallKey).toHaveBeenLastCalledWith(expect.objectContaining({ rotation: 1 }));
  });

  it('Leave eines anderen Users (Device-Identity) → kein Rekey', async () => {
    const { session } = await startActive('me');
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'other-user:device-9' });
      // Der Rekey-Entscheid ist synchron im Handler; feste Event-Loop-Runden
      // genügen, damit ein etwaiger asynchroner Folgepfad noch liefe.
      await flushAsync();
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1);
    expect(session.setE2EEKey).not.toHaveBeenCalled();
  });

  it('Nicht-Owner verlässt den Call → kein Rekey', async () => {
    const { session } = await startActive('me');
    const onDisconnected = session.roomHandlers.get('participantDisconnected');

    await act(async () => {
      onDisconnected?.({ identity: 'bob' });
      await flushAsync();
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1);
    expect(session.setE2EEKey).not.toHaveBeenCalled();
  });

  it('Epoch-Wechsel der Konversation → Rekey', async () => {
    const { session } = await startActive('me');
    mocks.conversations = [{ id: 'conv', kind: 'dm', keyEpoch: 1 }];
    mocks.listConversations.mockResolvedValue([{ id: 'conv', kind: 'dm', keyEpoch: 1 }]);
    const onConnected = session.roomHandlers.get('participantConnected');

    await act(async () => {
      // Render mit neuer Key-Epoche auslösen (Event → State-Update).
      onConnected?.({ identity: 'carol', name: 'Carol', isSpeaking: false });
    });
    await act(async () => {
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 1));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(2);
  });

  it('Late-Join übernimmt die Rotation; Rekey zählt hoch (Owner-Leave)', async () => {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.getCallKey.mockReturnValue({
      key: 'peer-key',
      epoch: 0,
      ownerUserId: 'aaa',
      expiresAt: Date.now() + 60_000,
      rotation: 4,
    });
    mocks.encryptCallKey.mockResolvedValue({
      callKey: { ...key('rekey-key'), rotation: 5 },
      requests: [{ clientId: 'k5' }],
    });

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    // Late-Join: vorhandener Key wird adoptiert, nichts erzeugt.
    expect(mocks.encryptCallKey).not.toHaveBeenCalled();

    const onDisconnected = session.roomHandlers.get('participantDisconnected');
    await act(async () => {
      mocks.getCallKey.mockReturnValue(null);
      onDisconnected?.({ identity: 'aaa' });
    });
    await act(async () => {
      await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('rekey-key', 5));
    });

    expect(mocks.encryptCallKey).toHaveBeenCalledWith(expect.objectContaining({ rotation: 5 }));
    expect(mocks.commitCallKey).toHaveBeenCalledWith('conv', expect.objectContaining({ rotation: 5 }));
  });

  it('Owner rebroadcastet den bestehenden Key bei ParticipantConnected', async () => {
    const { session } = await startActive();
    mocks.getCallKey.mockReturnValue({ key: 'call-key', ownerUserId: 'me', expiresAt: Date.now() + 60_000 });
    mocks.broadcastCallKey.mockResolvedValue({ requests: [{ clientId: 'bc' }] });

    const onConnected = session.roomHandlers.get('participantConnected');
    await act(async () => {
      onConnected?.({ identity: 'carol', name: 'Carol', isSpeaking: false });
      await waitForAssertion(() => expect(mocks.broadcastCallKey).toHaveBeenCalled());
    });

    expect(mocks.broadcastCallKey).toHaveBeenCalledWith(
      expect.objectContaining({
        ownerUserId: 'me',
        callKey: expect.objectContaining({ key: 'call-key' }),
      }),
    );
    expect(mocks.sendMessage).toHaveBeenCalledWith('conv', { clientId: 'bc' });
    // Kein Rekey/Key-Wechsel.
    expect(session.setE2EEKey).not.toHaveBeenCalled();
  });

  it('Nicht-Owner broadcastet den Key nicht', async () => {
    mocks.getCallKey.mockReturnValue({ key: 'peer-key', ownerUserId: 'aaa', expiresAt: Date.now() + 60_000 });
    const { session } = await startActive();
    const onConnected = session.roomHandlers.get('participantConnected');

    await act(async () => {
      onConnected?.({ identity: 'carol', name: 'Carol', isSpeaking: false });
      await flushAsync();
    });
    expect(mocks.broadcastCallKey).not.toHaveBeenCalled();
  });

  it('ParticipantConnected (Late-Join) → KEIN Rekey/setE2EEKey', async () => {
    const { session } = await startActive();
    const onConnected = session.roomHandlers.get('participantConnected');
    expect(onConnected).toBeDefined();

    await act(async () => {
      onConnected?.({ identity: 'carol', name: 'Carol', isSpeaking: false });
      await flushAsync();
    });

    expect(session.setE2EEKey).not.toHaveBeenCalled();
    expect(mocks.encryptCallKey).toHaveBeenCalledTimes(1); // nur Start
  });

  it('e2eeEnabled wird nach dem Mic-Publish erneut gelesen', async () => {
    const session = makeSession();
    session.e2eeEnabled = false;
    session.setMicEnabled = vi.fn(async () => {
      session.e2eeEnabled = true;
      return undefined;
    });
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    expect(result.current.sframe).toBe(true);
  });

  it('Status-Watch zieht e2eeEnabled nach (false → true)', async () => {
    const session = makeSession();
    session.e2eeEnabled = false;
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    expect(result.current.status).toBe('active');
    expect(result.current.sframe).toBe(false);

    session.e2eeEnabled = true;
    // Key-/Status-Watch: explizit auf den übernommenen Wert warten statt
    // einen echten 200-ms-Sleep zu raten (Intervall im Test: 10 ms).
    // RTL-`waitFor` (act-aware), weil hier React-State geprüft wird.
    await waitFor(() => expect(result.current.sframe).toBe(true));
  });

  it('e2eeEnabled bleibt false → Initial-Poll setzt sichtbaren Hinweis', async () => {
    const session = makeSession();
    session.e2eeEnabled = false;
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    expect(result.current.status).toBe('active');

    // Der Initial-Poll läuft bis zum SFRAME_ACTIVATION_TIMEOUT_MS ab; auf das
    // Ergebnis warten statt eine feste Wanduhr-Dauer zu schlafen.
    await waitFor(() =>
      expect(result.current.notice).toBe('SFrame-E2EE konnte nicht aktiviert werden'),
    );
    expect(result.current.sframe).toBe(false);
    expect(result.current.status).toBe('active');
  });

  it('Key-Watch: geänderter getCallKey → setE2EEKey', async () => {
    const { session } = await startActive();
    mocks.getCallKey.mockReturnValue({ key: 'watch-key', ownerUserId: 'me', expiresAt: Date.now() + 60_000 });

    await waitForAssertion(() => expect(session.setE2EEKey).toHaveBeenCalledWith('watch-key', 0));
  });

  it('keyFingerprint wird gesetzt und ändert sich bei Key-Wechsel', async () => {
    const { result } = await startActive();
    // Auf den asynchron gesetzten Fingerprint warten statt 30 ms zu schlafen.
    // RTL-`waitFor` (act-aware), weil hier React-State geprüft wird.
    await waitFor(() => expect(result.current.keyFingerprint).toMatch(/^[0-9a-f]{8}$/));
    const initial = result.current.keyFingerprint;
    expect(initial).toMatch(/^[0-9a-f]{8}$/);

    mocks.getCallKey.mockReturnValue({ key: 'watch-key', ownerUserId: 'me', expiresAt: Date.now() + 60_000 });
    // Key-Watch (10-ms-Intervall im Test) übernimmt den neuen Key; auf den
    // tatsächlichen Wechsel warten statt eine Wanduhr-Dauer zu raten.
    await waitFor(() => expect(result.current.keyFingerprint).not.toBe(initial));
    const rotated = result.current.keyFingerprint;
    expect(rotated).toMatch(/^[0-9a-f]{8}$/);
    expect(rotated).not.toBe(initial);
  });

  it('screenEncrypted folgt session.screenShareEncrypted beim Toggle', async () => {
    const { session, result } = await startActive();
    session.setScreenShare.mockImplementationOnce(async () => {
      session.screenShareEncrypted = true;
    });
    await act(async () => {
      await result.current.setScreenShareMode('text');
    });
    expect(result.current.screenEncrypted).toBe(true);

    session.setScreenShare.mockImplementationOnce(async () => {
      session.screenShareEncrypted = false;
    });
    await act(async () => {
      await result.current.setScreenShareMode(null);
    });
    expect(result.current.screenEncrypted).toBe(false);
  });

  it('endCall → clearCallKeys + Watch aus, sframe false', async () => {
    const { result } = await startActive();
    const clearsBefore = mocks.clearCallKeys.mock.calls.length;

    await act(async () => {
      await result.current.endCall();
    });

    expect(mocks.clearCallKeys.mock.calls.length).toBeGreaterThan(clearsBefore);
    expect(result.current.sframe).toBe(false);
    expect(result.current.status).toBe('idle');
  });

  it('Unmount → clearCallKeys (Erasure)', async () => {
    const session = makeSession();
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    const hook = renderHook(() => useCall());
    await act(async () => {
      await hook.result.current.startCall('conv');
    });
    const clearsBefore = mocks.clearCallKeys.mock.calls.length;

    hook.unmount();

    expect(mocks.clearCallKeys.mock.calls.length).toBeGreaterThan(clearsBefore);
  });
});

describe('P2: Doppelstart-Race', () => {
  it('zwei Start-Aufrufe im selben Tick → nur ein rtcToken/Connect', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    let start: Promise<void> | undefined;
    await act(async () => {
      start = result.current.startCall('conv');
      void result.current.startCall('conv');
    });
    await act(async () => {
      await start;
    });

    expect(result.current.status).toBe('active');
    expect(mocks.rtcToken).toHaveBeenCalledTimes(1);
    expect(mocks.connect).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.endCall();
    });
  });
});

describe('Remote-SFrame-Prüfung', () => {
  function remoteParticipant(...encrypted: boolean[]) {
    return {
      trackPublications: new Map(
        encrypted.map((value, index) => [`pub-${index}`, { track: {}, isEncrypted: value }]),
      ),
    };
  }

  async function startWithRemote(participant: unknown | null) {
    const session = makeSession();
    if (participant !== null) session.room.remoteParticipants.set('bob:device-1', participant);
    mocks.connect.mockResolvedValue(session);
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    const hook = renderHook(() => useCall());
    await act(async () => {
      await hook.result.current.startCall('conv');
    });
    return { session, result: hook.result };
  }

  it('alle Remote-Publications verschlüsselt → all', async () => {
    const { result } = await startWithRemote(remoteParticipant(true, true));
    expect(result.current.remoteEncryption).toBe('all');
  });

  it('eine unverschlüsselte Remote-Publication → partial', async () => {
    const { result } = await startWithRemote(remoteParticipant(true, false));
    expect(result.current.remoteEncryption).toBe('partial');
  });

  it('keine Remotes → unknown', async () => {
    const { result } = await startWithRemote(null);
    expect(result.current.remoteEncryption).toBe('unknown');
  });

  it('ParticipantConnected mit unverschlüsseltem Track → partial (Live-Update)', async () => {
    const { session, result } = await startWithRemote(null);
    expect(result.current.remoteEncryption).toBe('unknown');

    const onConnected = session.roomHandlers.get('participantConnected');
    await act(async () => {
      session.room.remoteParticipants.set('carol:device-2', remoteParticipant(false));
      onConnected?.({ identity: 'carol:device-2', name: 'Carol', isSpeaking: false });
    });

    expect(result.current.remoteEncryption).toBe('partial');
  });
});

describe('P1: unerwarteter Disconnect räumt voll auf', () => {
  it('Room-Disconnect → session.disconnect (Mic/Screen/Audio) + Status error', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    expect(result.current.status).toBe('active');
    expect(session.setMicEnabled).toHaveBeenCalledWith(true);

    const onDisconnected = session.handlers.get('disconnected');
    expect(onDisconnected).toBeDefined();
    await act(async () => {
      onDisconnected?.(undefined);
      await Promise.resolve();
    });

    expect(session.disconnect).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe('error');
    expect(result.current.error).toBe('Verbindung zum Sprachserver beendet.');
  });
});

describe('Remote-Screen-Share (Video)', () => {
  it('TrackSubscribed (Video/screen_share) setzt remoteScreen, Unsubscribed leert ihn', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });

    const onSubscribed = session.roomHandlers.get('trackSubscribed');
    expect(onSubscribed).toBeDefined();
    const track = { kind: 'video', source: 'screen_share', sid: 'video-1' };
    act(() => {
      onSubscribed?.(track, { source: 'screen_share' }, { identity: 'alice', name: 'Alice' });
    });
    expect(result.current.remoteScreen?.participantName).toBe('Alice');
    expect(result.current.remoteScreen?.track).toBe(track);

    const onUnsubscribed = session.roomHandlers.get('trackUnsubscribed');
    act(() => {
      onUnsubscribed?.(track, { source: 'screen_share' }, { identity: 'alice', name: 'Alice' });
    });
    expect(result.current.remoteScreen).toBeNull();
  });

  it('Participant-Disconnect räumt den Video-Stream auf', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    const onSubscribed = session.roomHandlers.get('trackSubscribed');
    const track = { kind: 'video', source: 'screen_share', sid: 'video-1' };
    act(() => {
      onSubscribed?.(track, { source: 'screen_share' }, { identity: 'alice', name: 'Alice' });
    });
    expect(result.current.remoteScreen).not.toBeNull();

    const onParticipantDisconnected = session.roomHandlers.get('participantDisconnected');
    act(() => {
      onParticipantDisconnected?.({ identity: 'alice' });
    });
    expect(result.current.remoteScreen).toBeNull();
  });

  it('Nicht-Screen-Video (Kamera) setzt kein remoteScreen', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    const onSubscribed = session.roomHandlers.get('trackSubscribed');
    act(() => {
      onSubscribed?.(
        { kind: 'video', source: 'camera', sid: 'cam-1' },
        { source: 'camera' },
        { identity: 'alice', name: 'Alice' },
      );
    });
    expect(result.current.remoteScreen).toBeNull();
  });
});

describe('P2: Screen-Share-Moduswechsel im UI-State', () => {
  it('text → motion ruft setScreenShare(motion,true) nach Erfolg', async () => {
    const session = makeSession();
    mocks.rtcToken.mockResolvedValue(tokenResponse());
    mocks.connect.mockResolvedValue(session);

    const { result } = renderHook(() => useCall());
    await act(async () => {
      await result.current.startCall('conv');
    });
    await act(async () => {
      await result.current.setScreenShareMode('text');
    });
    await act(async () => {
      await result.current.setScreenShareMode('motion');
    });

    expect(session.setScreenShare).toHaveBeenNthCalledWith(1, 'text', true);
    expect(session.setScreenShare).toHaveBeenNthCalledWith(2, 'motion', true);
    expect(result.current.screenShare).toBe('motion');
  });
});
