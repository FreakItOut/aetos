import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  LocalTrackPublication,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
} from 'livekit-client';
import type { CallSession } from '@nexus/media';
import type {
  CallSummary,
  ConversationDevice,
  ConversationSummary,
  SendMessageRequest,
  WsServerMessage,
} from '@nexus/protocol';
import { ApiError, type NexusE2EE } from '@nexus/sdk';
import { useChat } from '../hooks/useChat';
import { loadCallModules, type CallMediaModules } from './callModules';
import { parseCallDiagnostics, type CallDiagnostics } from './callDiagnostics';
import { apiClient } from '../lib/client';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { readStoredLanguage, translate, useI18n } from '../i18n/I18nProvider';
import {
  callConversationTitle,
  incomingCallRemainingMs,
  shouldRingForInvite,
  type IncomingCallState,
  type OutgoingCallState,
} from './callSignaling';
import { ringtone } from './ringtone';
import { subscribeNotificationMessages } from '../notifications/notificationActions';
import { readMuteRingtone, writeMuteRingtone } from '../lib/callPreferences';
import { currentPreferences } from '../lib/preferences';
import e2eeWorkerUrl from 'livekit-client/e2ee-worker?url';
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import simdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import {
  CALL_KEY_SETTLE_MS,
  KEY_WATCH_INTERVAL_MS,
  SFRAME_ACTIVATION_FAILED_NOTICE,
  SFRAME_ACTIVATION_TIMEOUT_MS,
  SFRAME_POLL_INTERVAL_MS,
  addParticipant,
  callKeyWaitPlan,
  canStartCall,
  identityBelongsToUser,
  remoteEncryptionState,
  type RemoteEncryption,
  formatDuration,
  keyFingerprint,
  mapQuality,
  nextScreenShare,
  removeParticipant,
  setActiveSpeakers,
  waitForCallKey,
  type CallParticipantState,
  type CallQuality,
  type CallStatus,
  type ScreenShareMode,
} from './callState';

export interface MicDevice {
  deviceId: string;
  label: string;
}

/** Aktiver Remote-Screen-Share (Video) eines anderen Teilnehmers. */
export interface RemoteScreenShare {
  track: RemoteTrack;
  participantName: string;
  participantIdentity: string;
}

export interface UseCallResult {
  status: CallStatus;
  error: string | null;
  /** Hinweis (z. B. kein Mikrofonzugriff). */
  notice: string | null;
  conversationId: string | null;
  participants: CallParticipantState[];
  micEnabled: boolean;
  screenShare: ScreenShareMode;
  quality: CallQuality;
  durationMs: number;
  durationLabel: string;
  micDevices: MicDevice[];
  activeMicDeviceId: string | null;
  /** Remote-Screen-Share-Video (null, wenn niemand teilt). */
  remoteScreen: RemoteScreenShare | null;
  /** true, wenn der Call mit SFrame-E2EE (Call-Key) verbunden ist. */
  sframe: boolean;
  /** Kurzer SHA-256-Fingerprint des aktuellen Call-Keys (8 Hex), sonst null. */
  keyFingerprint: string | null;
  /** true, wenn die lokale Screen-Share-Video-Publication verschlüsselt ist. */
  screenEncrypted: boolean;
  /** Remote-SFrame-Prüfung: alle/teilweise/keine prüfbaren Tracks. */
  remoteEncryption: RemoteEncryption;
  /** Best-effort-Verbindungsdiagnose (direkt/Relay + RTT); null wenn unbekannt. */
  diagnostics?: CallDiagnostics | null | undefined;
  /** Eingehender Anruf (Klingel-UI), solange der Server `ringing` meldet. */
  incomingCall: IncomingCallState | null;
  /** Restliche Klingelzeit (60-s-Fenster des Servers). */
  incomingRemainingMs: number;
  /** Klingelton stummgeschaltet (nur lokal). */
  ringtoneMuted: boolean;
  /** Ausgehender Anruf, der auf Annahme wartet (Status `ringing`). */
  outgoingCall: OutgoingCallState | null;
  /** Initiator in einer Gruppe: „Für alle beenden" anbieten. */
  canEndCallForAll: boolean;
  endCallForAll(): Promise<void>;
  startCall(conversationId: string): Promise<void>;
  /** Neuer Anruf: erst `invite`, Medienstart folgt bei `call.updated`/active. */
  startOutgoingCall(conversationId: string): Promise<void>;
  acceptIncomingCall(): Promise<void>;
  declineIncomingCall(options?: { busy?: boolean }): Promise<void>;
  toggleRingtoneMuted(): void;
  clearNotice(): void;
  endCall(): Promise<void>;
  toggleMic(): Promise<void>;
  setScreenShareMode(mode: 'text' | 'motion' | null): Promise<void>;
  selectMicDevice(deviceId: string): Promise<void>;
  refreshDevices(): Promise<void>;
  clearError(): void;
}

const RNNOISE_ASSETS = { workletUrl, wasmUrl, simdUrl };
const AUDIO_KIND = 'audio';
const SCREEN_SOURCE = 'screen_share';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Einheitliche, deutsche Fehlermeldung für Call-REST-Aufrufe. */
function callFailureMessage(cause: unknown, fallback: string): string {
  const language = readStoredLanguage();
  if (cause instanceof ApiError) {
    if (cause.code === 'network_error') return translate(language, 'call.error.serverUnreachable');
    if (cause.status === 403) return translate(language, 'call.error.notMember');
    if (cause.status === 503) return translate(language, 'call.error.unavailable');
    if (cause.status === 409) return translate(language, 'call.error.notAvailable');
    return cause.message.trim() !== '' ? cause.message : fallback;
  }
  return cause instanceof Error && cause.message.trim() !== '' ? cause.message : fallback;
}

/** REST-Endpunkt vorhanden? (Tests/ältere Server mocken ihn nicht.) */
function hasCallApi(name: 'inviteCall' | 'answerCall' | 'declineCall' | 'endCall' | 'callHistory'): boolean {
  return typeof (apiClient as unknown as Record<string, unknown>)[name] === 'function';
}

/** Kurzer Hinweis nach einem beendeten Anruf. */
function callEndNotice(reason: string | null | undefined): string {
  const language = readStoredLanguage();
  if (reason === 'declined') return translate(language, 'call.notice.declined');
  if (reason === 'timeout' || reason === 'missed') return translate(language, 'call.notice.missed');
  if (reason === 'busy') return translate(language, 'call.notice.busy');
  if (reason === 'cancelled') return translate(language, 'call.notice.cancelled');
  return translate(language, 'call.notice.ended');
}

interface StoredCallKey {
  key: string;
  epoch: number;
  ownerUserId: string;
  expiresAt: number;
  rotation: number;
}

type CallKeyShape = StoredCallKey;

type CallKeyBroadcastFn = (input: {
  conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>;
  devices: ConversationDevice[];
  callKey: CallKeyShape;
  ownerUserId: string;
}) => Promise<{ requests: SendMessageRequest[] }>;

function rotationOf(value: unknown): number {
  if (typeof value === 'object' && value !== null) {
    const rotation = (value as { rotation?: unknown }).rotation;
    if (typeof rotation === 'number' && Number.isFinite(rotation)) return rotation;
  }
  return 0;
}

/** SDK liefert `rotation`; defensiv auf 0 normalisieren (ältere Stores). */
function toStoredCallKey(
  raw: {
    key: string;
    ownerUserId: string;
    expiresAt: number;
    rotation?: number | undefined;
  } | null,
  epoch: number,
): StoredCallKey | null {
  if (raw === null) return null;
  return {
    key: raw.key,
    epoch,
    ownerUserId: raw.ownerUserId,
    expiresAt: raw.expiresAt,
    rotation: rotationOf(raw),
  };
}

function readCallKey(
  instance: NexusE2EE,
  conversationId: string,
  epoch: number,
): StoredCallKey | null {
  return toStoredCallKey(instance.getCallKey(conversationId, epoch), epoch);
}

function participantState(participant: {
  identity: string;
  name?: string | undefined;
  isSpeaking: boolean;
}): CallParticipantState {
  return {
    identity: participant.identity,
    name:
      participant.name !== undefined && participant.name !== ''
        ? participant.name
        : participant.identity,
    isSpeaking: participant.isSpeaking,
  };
}

/**
 * Call-Lebenszyklus gegen `@nexus/media` (LiveKit). Schwere Abhängigkeiten
 * (`@nexus/media`, `livekit-client`) werden erst beim Call dynamisch geladen,
 * damit der Haupt-Chunk schlank bleibt.
 */
export function useCall(): UseCallResult {
  const { t } = useI18n();
  const { e2ee } = useE2EE();
  const { profile } = useAuth();
  const chat = useChat();
  const { conversations } = chat;
  const ownerUserId = profile?.user.id ?? null;

  const [status, setStatus] = useState<CallStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<CallParticipantState[]>([]);
  const [micEnabled, setMicEnabled] = useState(false);
  const [screenShare, setScreenShare] = useState<ScreenShareMode>('off');
  const [quality, setQuality] = useState<CallQuality>('unknown');
  const [durationMs, setDurationMs] = useState(0);
  const [micDevices, setMicDevices] = useState<MicDevice[]>([]);
  const [activeMicDeviceId, setActiveMicDeviceId] = useState<string | null>(null);
  const [remoteScreen, setRemoteScreen] = useState<RemoteScreenShare | null>(null);
  const [sframe, setSframe] = useState(false);
  const [keyFingerprintValue, setKeyFingerprintValue] = useState<string | null>(null);
  const [screenEncrypted, setScreenEncrypted] = useState(false);
  const [remoteEncryption, setRemoteEncryption] = useState<RemoteEncryption>('unknown');
  const [diagnostics, setDiagnostics] = useState<CallDiagnostics | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallState | null>(null);
  const [incomingRemainingMs, setIncomingRemainingMs] = useState(0);
  const [ringtoneMuted, setRingtoneMuted] = useState(() => readMuteRingtone());
  const [outgoingCall, setOutgoingCall] = useState<OutgoingCallState | null>(null);
  const [activeCall, setActiveCall] = useState<CallSummary | null>(null);

  const statusRef = useRef<CallStatus>('idle');
  statusRef.current = status;
  const incomingRef = useRef<IncomingCallState | null>(null);
  incomingRef.current = incomingCall;
  const outgoingRef = useRef<OutgoingCallState | null>(null);
  outgoingRef.current = outgoingCall;
  const activeCallRef = useRef<CallSummary | null>(null);
  activeCallRef.current = activeCall;
  const ringtoneMutedRef = useRef(false);
  ringtoneMutedRef.current = ringtoneMuted;
  /** Signalisierter Call, dessen Medien wir gerade verbunden haben. */
  const activeCallIdRef = useRef<string | null>(null);
  const conversationsRef = useRef<ConversationSummary[]>(conversations);
  conversationsRef.current = conversations;
  const conversationIdRef = useRef<string | null>(null);
  conversationIdRef.current = conversationId;
  const chatRef = useRef(chat);
  chatRef.current = chat;
  /** Aktueller WS-/SW-Handler (stabile Subscription, frische Closure). */
  const signalHandlerRef = useRef<(message: WsServerMessage) => void>(() => undefined);
  const notificationHandlerRef = useRef<(data: unknown, action?: string) => void>(() => undefined);
  const sessionRef = useRef<CallSession | null>(null);
  const livekitRef = useRef<CallMediaModules['livekit'] | null>(null);
  const startedAtRef = useRef<number | null>(null);
  const subscriptionOffsRef = useRef<Array<() => void>>([]);
  const audioContainerRef = useRef<HTMLDivElement | null>(null);
  const audioElementsRef = useRef<Map<string, HTMLMediaElement>>(new Map());
  const endingRef = useRef(false);
  /** Synchroner Doppelstart-Guard. */
  const startingRef = useRef(false);
  /** Generationszähler: invalidiert laufende `startCall`-Ketten. */
  const startGenRef = useRef(0);
  /** Aktuelle E2EE-Instanz für Reset/Key-Watch (stabile Ref für Callbacks). */
  const e2eeRef = useRef(e2ee);
  e2eeRef.current = e2ee;
  const ownerUserIdRef = useRef<string | null>(ownerUserId);
  ownerUserIdRef.current = ownerUserId;
  const keyConversationIdRef = useRef<string | null>(null);
  const currentKeyRef = useRef<{ key: string; ownerUserId: string; rotation: number } | null>(null);
  const epochRef = useRef<number | null>(null);
  const callConversationRef = useRef<ConversationSummary | null>(null);
  const callDevicesRef = useRef<ConversationDevice[] | null>(null);
  /** Kein paralleles Rekey; ein Event währenddessen wird einmal gequeued. */
  const rekeyingRef = useRef(false);
  const rekeyQueuedRef = useRef(false);

  /** Fingerprint asynchron aktualisieren (nur für den noch aktuellen Key). */
  const updateKeyFingerprint = useCallback((key: string): void => {
    void keyFingerprint(key)
      .then((fingerprint) => {
        if (currentKeyRef.current?.key === key) setKeyFingerprintValue(fingerprint);
      })
      .catch(() => undefined);
  }, []);

  // ── Remote-Audio ────────────────────────────────────────────────────────

  const ensureAudioContainer = useCallback((): HTMLDivElement => {
    if (audioContainerRef.current === null) {
      const container = document.createElement('div');
      container.style.display = 'none';
      container.setAttribute('data-nexus-call-audio', '');
      document.body.appendChild(container);
      audioContainerRef.current = container;
    }
    return audioContainerRef.current;
  }, []);

  const attachRemoteAudio = useCallback(
    (track: RemoteTrack): void => {
      const key = track.sid ?? track.mediaStreamID;
      if (audioElementsRef.current.has(key)) return;
      const element = track.attach();
      element.autoplay = true;
      element.setAttribute('playsinline', '');
      element.className = 'hidden';
      ensureAudioContainer().appendChild(element);
      audioElementsRef.current.set(key, element);
      void element.play().catch(() => undefined);
    },
    [ensureAudioContainer],
  );

  const detachRemoteAudio = useCallback((track: RemoteTrack): void => {
    for (const element of track.detach()) element.remove();
    const key = track.sid ?? track.mediaStreamID;
    audioElementsRef.current.delete(key);
  }, []);

  const detachAllAudio = useCallback((): void => {
    for (const element of audioElementsRef.current.values()) element.remove();
    audioElementsRef.current.clear();
    audioContainerRef.current?.remove();
    audioContainerRef.current = null;
  }, []);

  const cleanupSubscriptions = useCallback((): void => {
    for (const off of subscriptionOffsRef.current) off();
    subscriptionOffsRef.current = [];
  }, []);

  /** Remote-Publications prüfen (SFrame-Agreement nicht nur anzeigen). */
  const refreshRemoteEncryption = useCallback((room: Room): void => {
    setRemoteEncryption(
      remoteEncryptionState(
        [...room.remoteParticipants.values()].map((participant) => ({
          trackPublications: participant.trackPublications.values(),
        })),
      ),
    );
  }, []);

  const resetCallState = useCallback(
    (next: CallStatus, message: string | null): void => {
      // Erasure: Call-Keys dieser Konversation verwerfen (Start/Ende/Disconnect).
      const keyConversationId = keyConversationIdRef.current;
      if (keyConversationId !== null) {
        void e2eeRef.current?.clearCallKeys(keyConversationId).catch(() => undefined);
      }
      keyConversationIdRef.current = null;
      currentKeyRef.current = null;
      epochRef.current = null;
      callConversationRef.current = null;
      callDevicesRef.current = null;
      rekeyingRef.current = false;
      rekeyQueuedRef.current = false;

      cleanupSubscriptions();
      detachAllAudio();
      sessionRef.current = null;
      startedAtRef.current = null;
      activeCallIdRef.current = null;
      ringtone.stop();
      incomingRef.current = null;
      outgoingRef.current = null;
      activeCallRef.current = null;
      setIncomingCall(null);
      setOutgoingCall(null);
      setActiveCall(null);
      setIncomingRemainingMs(0);
      setStatus(next);
      setError(message);
      setNotice(null);
      setParticipants([]);
      setMicEnabled(false);
      setScreenShare('off');
      setQuality('unknown');
      setDurationMs(0);
      setMicDevices([]);
      setActiveMicDeviceId(null);
      setRemoteScreen(null);
      setSframe(false);
      setKeyFingerprintValue(null);
      setScreenEncrypted(false);
      setRemoteEncryption('unknown');
      setDiagnostics(null);
    },
    [cleanupSubscriptions, detachAllAudio],
  );

  const syncExistingAudio = useCallback(
    (room: Room): void => {
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          if (publication.kind === AUDIO_KIND && publication.track) {
            attachRemoteAudio(publication.track);
          }
        }
      }
    },
    [attachRemoteAudio],
  );

  // ── Geräte ──────────────────────────────────────────────────────────────

  const refreshDevices = useCallback(async (): Promise<void> => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      setMicDevices(
        devices
          .filter((device) => device.kind === 'audioinput')
          .map((device) => ({
            deviceId: device.deviceId,
            label: device.label !== '' ? device.label : 'Mikrofon',
          })),
      );
    } catch {
      // Geräte-Enumeration ist optional.
    }
  }, []);

  // ── Rekey (Join/Leave) ─────────────────────────────────────────────────

  const rekey = useCallback(async (): Promise<void> => {
    if (statusRef.current !== 'active') return;
    if (rekeyingRef.current) {
      // Ein Event während eines laufenden Rekey → einmal nachholen.
      rekeyQueuedRef.current = true;
      return;
    }
    rekeyingRef.current = true;
    const isCallCurrent = (): boolean => statusRef.current === 'active' && !endingRef.current;
    try {
      do {
        rekeyQueuedRef.current = false;
        const convId = keyConversationIdRef.current;
        const e2eeInstance = e2eeRef.current;
        const session = sessionRef.current;
        const owner = ownerUserIdRef.current;
        if (convId === null || e2eeInstance === null || session === null || owner === null) return;

        try {
          const conversations = await apiClient.listConversations();
          if (!isCallCurrent()) return;
          const conversation = conversations.find((item) => item.id === convId);
          if (conversation === undefined) throw new Error('Konversation nicht gefunden.');
          const devices = await apiClient.conversationDevices(convId);
          if (!isCallCurrent()) return;

          // Kein Clear (Clear-Race): Force-New überschreibt nur den eigenen
          // Owner-Eintrag; fremde Keys bleiben für die deterministische Auswahl.
          const currentRotation = currentKeyRef.current?.rotation ?? 0;
          const desiredRotation = currentRotation + 1;

          // Rekey-Election unter den AKTUELLEN Call-Teilnehmern (nicht allen
          // Konversationsmitgliedern): nur der niedrigste Rang erzeugt; höhere
          // Ränge warten auf dessen Key und adoptieren ihn.
          const callUserIds = [
            ...new Set(
              session
                .participants()
                .map((participant) => participant.identity.split(':')[0] ?? '')
                .filter((userId) => userId.length > 0),
            ),
          ].sort();
          const plan = callKeyWaitPlan(callUserIds, owner);
          let adopted: StoredCallKey | null = null;
          if (plan.waitMs > 0) {
            const waited = await waitForCallKey({
              getKey: () => {
                const key = readCallKey(e2eeInstance, convId, conversation.keyEpoch);
                // Nur eine NEUE Rotation zählt (der alte Key liegt noch im Store).
                return key !== null && key.rotation > currentRotation ? key : null;
              },
              wait: (ms) => sleep(ms),
              isCurrent: isCallCurrent,
              timeoutMs: plan.waitMs,
            });
            if (!isCallCurrent()) return;
            adopted = waited === null ? null : toStoredCallKey(waited, conversation.keyEpoch);
          }

          if (adopted !== null) {
            callConversationRef.current = conversation;
            callDevicesRef.current = devices;
            epochRef.current = adopted.epoch;
            currentKeyRef.current = {
              key: adopted.key,
              ownerUserId: adopted.ownerUserId,
              rotation: adopted.rotation,
            };
            updateKeyFingerprint(adopted.key);
            await session.setE2EEKey(adopted.key, adopted.rotation);
            if (!isCallCurrent()) return;
            setSframe(session.e2eeEnabled);
          } else {
            const created = await e2eeInstance.encryptCallKey({
              conversation,
              devices,
              ownerUserId: owner,
              rotation: desiredRotation,
            });
            if (!isCallCurrent()) return;
            for (const request of created.requests) {
              await apiClient.sendMessage(convId, request);
            }
            if (!isCallCurrent()) return;
            const commitKey: CallKeyShape = { ...created.callKey, rotation: desiredRotation };
            e2eeInstance.commitCallKey(convId, commitKey);

            await sleep(CALL_KEY_SETTLE_MS);
            if (!isCallCurrent()) return;
            const stored = readCallKey(e2eeInstance, convId, created.callKey.epoch);
            const selected: CallKeyShape = stored ?? {
              ...created.callKey,
              rotation: desiredRotation,
            };
            const rotation = Math.max(rotationOf(selected), desiredRotation);

            callConversationRef.current = conversation;
            callDevicesRef.current = devices;
            epochRef.current = created.callKey.epoch;
            currentKeyRef.current = {
              key: selected.key,
              ownerUserId: selected.ownerUserId,
              rotation,
            };
            updateKeyFingerprint(selected.key);

            await session.setE2EEKey(selected.key, rotation);
            if (!isCallCurrent()) return;
            setSframe(session.e2eeEnabled);
          }
        } catch {
          if (isCallCurrent()) {
            setSframe(false);
            setNotice('SFrame-Rekey fehlgeschlagen');
          }
        }
      } while (rekeyQueuedRef.current && isCallCurrent());
    } finally {
      rekeyingRef.current = false;
    }
  }, [updateKeyFingerprint]);

  /**
   * Neue Teilnehmer: Ist der lokale Nutzer der Owner des aktuellen Keys, den
   * bestehenden Key erneut an alle Geräte verteilen (Neuling adoptiert ihn).
   * Kein Key-Change, kein Rekey.
   */
  const broadcastCurrentCallKey = useCallback(async (): Promise<void> => {
    const e2eeInstance = e2eeRef.current;
    const convId = keyConversationIdRef.current;
    const conv = callConversationRef.current;
    const session = sessionRef.current;
    const owner = ownerUserIdRef.current;
    const epoch = epochRef.current;
    const current = currentKeyRef.current;
    if (
      e2eeInstance === null ||
      convId === null ||
      conv === null ||
      session === null ||
      owner === null ||
      epoch === null ||
      current === null ||
      current.ownerUserId !== owner
    ) {
      return;
    }
    const broadcaster = e2eeInstance as unknown as { broadcastCallKey?: CallKeyBroadcastFn };
    if (typeof broadcaster.broadcastCallKey !== 'function') return;

    const gen = startGenRef.current;
    const isCallCurrent = (): boolean =>
      gen === startGenRef.current && statusRef.current === 'active';
    try {
      const devices = await apiClient.conversationDevices(convId);
      if (!isCallCurrent()) return;
      const full = readCallKey(e2eeInstance, convId, epoch);
      if (full === null || full.ownerUserId !== owner) return;
      const broadcastKey: CallKeyShape = { ...full, epoch };
      const result = await broadcaster.broadcastCallKey({
        conversation: conv,
        devices,
        callKey: broadcastKey,
        ownerUserId: owner,
      });
      if (!isCallCurrent()) return;
      for (const request of result.requests) {
        await apiClient.sendMessage(convId, request);
      }
    } catch {
      // best-effort; der Neuling wartet ggf. weiter bzw. erzeugt selbst.
    }
  }, []);

  // ── Session-Events ─────────────────────────────────────────────────────

  const subscribeToSession = useCallback(
    (session: CallSession): void => {
      const livekit = livekitRef.current;
      if (livekit === null) return;
      const { RoomEvent } = livekit;
      const offs: Array<() => void> = [];

      offs.push(session.on('quality', (value) => setQuality(mapQuality(value))));
      offs.push(
        session.on('disconnected', () => {
          if (endingRef.current) return;
          // Unerwarteter Disconnect: volles Teardown (Mic/Screen/Audio).
          startGenRef.current += 1;
          void session.disconnect().catch(() => undefined);
          resetCallState('error', t('call.error.serverClosed'));
        }),
      );

      const room = session.room;
      const onParticipantConnected = (participant: RemoteParticipant): void => {
        // Late-Join: KEIN Rekey. Nur der Owner rebroadcastet den bestehenden
        // Key an das neue Gerät (Neuling adoptiert ihn).
        setParticipants((current) => addParticipant(current, participantState(participant)));
        refreshRemoteEncryption(room);
        if (statusRef.current === 'active') void broadcastCurrentCallKey();
      };
      const onParticipantDisconnected = (participant: RemoteParticipant): void => {
        setParticipants((current) => removeParticipant(current, participant.identity));
        refreshRemoteEncryption(room);
        // Screen-Share des Gehenden sofort entfernen (kein schwarzes Video).
        setRemoteScreen((current) =>
          current !== null && current.participantIdentity === participant.identity ? null : current,
        );
        // Rekey NUR, wenn der aktuelle Key-Owner den Call verlässt — nicht bei
        // jedem Remote-Leave/Netzwerk-Blip (kein Rekey-Sturm). LiveKit-Identity
        // ist `${userId}:${deviceId}`; der Key-Owner ist eine User-UUID.
        const owner = currentKeyRef.current?.ownerUserId ?? null;
        if (
          statusRef.current === 'active' &&
          !endingRef.current &&
          owner !== null &&
          identityBelongsToUser(participant.identity, owner)
        ) {
          void rekey();
        }
      };
      const onEncryptionError = (): void => {
        setSframe(false);
        setNotice('SFrame-Entschlüsselung fehlgeschlagen');
      };
      const onActiveSpeakers = (speakers: Participant[]): void => {
        setParticipants((current) =>
          setActiveSpeakers(
            current,
            speakers.map((speaker) => speaker.identity),
          ),
        );
      };
      const onTrackSubscribed = (
        track: RemoteTrack,
        publication: RemoteTrackPublication,
        participant: RemoteParticipant,
      ): void => {
        if (track.kind === AUDIO_KIND) {
          attachRemoteAudio(track);
        } else if (
          track.kind === 'video' &&
          (publication.source === SCREEN_SOURCE || track.source === SCREEN_SOURCE)
        ) {
          setRemoteScreen({
            track,
            participantName:
              participant.name !== undefined && participant.name !== ''
                ? participant.name
                : participant.identity,
            participantIdentity: participant.identity,
          });
        }
        refreshRemoteEncryption(room);
      };
      const onTrackUnsubscribed = (
        track: RemoteTrack,
        _publication: RemoteTrackPublication,
        _participant: RemoteParticipant,
      ): void => {
        if (track.kind === AUDIO_KIND) {
          detachRemoteAudio(track);
        }
        setRemoteScreen((current) =>
          current !== null && current.track === track ? null : current,
        );
        refreshRemoteEncryption(room);
      };
      const onLocalTrackUnpublished = (publication: LocalTrackPublication): void => {
        if (publication.source === SCREEN_SOURCE) setScreenShare('off');
      };

      room.on(RoomEvent.ParticipantConnected, onParticipantConnected);
      room.on(RoomEvent.ParticipantDisconnected, onParticipantDisconnected);
      room.on(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers);
      room.on(RoomEvent.TrackSubscribed, onTrackSubscribed);
      room.on(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed);
      room.on(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished);
      room.on(RoomEvent.EncryptionError, onEncryptionError);

      offs.push(
        () => room.off(RoomEvent.ParticipantConnected, onParticipantConnected),
        () => room.off(RoomEvent.ParticipantDisconnected, onParticipantDisconnected),
        () => room.off(RoomEvent.ActiveSpeakersChanged, onActiveSpeakers),
        () => room.off(RoomEvent.TrackSubscribed, onTrackSubscribed),
        () => room.off(RoomEvent.TrackUnsubscribed, onTrackUnsubscribed),
        () => room.off(RoomEvent.LocalTrackUnpublished, onLocalTrackUnpublished),
        () => room.off(RoomEvent.EncryptionError, onEncryptionError),
      );

      subscriptionOffsRef.current = offs;
      syncExistingAudio(room);
      refreshRemoteEncryption(room);
    },
    [
      attachRemoteAudio,
      detachRemoteAudio,
      resetCallState,
      syncExistingAudio,
      refreshRemoteEncryption,
      rekey,
      broadcastCurrentCallKey,
    ],
  );

  // ── Signalisierung: eingehend ───────────────────────────────────────────

  const dismissIncomingCall = useCallback((message: string | null = null): void => {
    ringtone.stop();
    incomingRef.current = null;
    setIncomingCall(null);
    setIncomingRemainingMs(0);
    if (message !== null) setNotice(message);
  }, []);

  const ringIncomingCall = useCallback((call: CallSummary): void => {
    if (!shouldRingForInvite(call)) return;
    if (incomingRef.current?.call.id === call.id) return;
    if (outgoingRef.current?.call.id === call.id) return;
    if (activeCallIdRef.current === call.id) return;

    const conversation =
      conversationsRef.current.find((item) => item.id === call.conversationId) ?? null;
    const next: IncomingCallState = {
      call,
      conversationTitle: callConversationTitle(
        conversation,
        ownerUserIdRef.current,
        call.initiatorName.trim() !== '' ? call.initiatorName : t('call.fallbackTitle'),
      ),
      receivedAt: Date.now(),
    };
    incomingRef.current = next;
    setIncomingCall(next);
    setIncomingRemainingMs(incomingCallRemainingMs(call));
  }, []);

  const declineIncomingCall = useCallback(
    async (_options: { busy?: boolean } = {}): Promise<void> => {
      const current = incomingRef.current;
      // Ton und Karte sofort weg — der REST-Aufruf darf die UI nicht blockieren.
      dismissIncomingCall(null);
      if (current === null) return;
      if (!hasCallApi('declineCall')) return;
      try {
        // Die API kennt (noch) keinen Grund; „Besetzt" nutzt denselben Aufruf.
        await apiClient.declineCall(current.call.id);
      } catch (cause) {
        setNotice(callFailureMessage(cause, t('call.error.declineFailed')));
      }
    },
    [dismissIncomingCall],
  );

  // ── Start ───────────────────────────────────────────────────────────────

  const startCall = useCallback(
    async (nextConversationId: string): Promise<void> => {
      if (startingRef.current || !canStartCall(statusRef.current, nextConversationId)) return;
      startingRef.current = true;
      const gen = ++startGenRef.current;
      const isCurrent = (): boolean => gen === startGenRef.current;

      // `statusRef` synchron, damit ein zweiter Start im selben Tick scheitert.
      statusRef.current = 'connecting';
      setStatus('connecting');
      setError(null);
      setNotice(null);
      setConversationId(nextConversationId);
      setParticipants([]);

      try {
        let rtc;
        try {
          rtc = await apiClient.rtcToken(nextConversationId);
        } catch (cause) {
          if (!isCurrent()) return;
          let message = 'Call konnte nicht gestartet werden.';
          if (cause instanceof ApiError && cause.status === 403) {
            message = t('call.error.notMember');
          } else if (cause instanceof ApiError && cause.code === 'network_error') {
            message = 'Sprachserver nicht erreichbar.';
          } else if (cause instanceof Error) {
            message = cause.message;
          }
          setStatus('error');
          setError(message);
          return;
        }
        if (!isCurrent()) return;

        // ── SFrame-Call-Key aushandeln (kein unverschlüsselter Fallback) ──
        if (e2ee === null) {
          setStatus('error');
          setError('Chat entsperren, um verschlüsselt zu telefonieren.');
          return;
        }
        if (ownerUserId === null) {
          setStatus('error');
          setError('Nicht angemeldet.');
          return;
        }

        let conversation: ConversationSummary | null = null;
        let devices: ConversationDevice[] | null = null;
        try {
          const conversations = await apiClient.listConversations();
          if (!isCurrent()) return;
          conversation = conversations.find((item) => item.id === nextConversationId) ?? null;
          if (conversation !== null) {
            devices = await apiClient.conversationDevices(nextConversationId);
          }
        } catch {
          if (!isCurrent()) return;
          setStatus('error');
          setError(t('call.error.keyNegotiation'));
          return;
        }
        if (!isCurrent()) return;
        if (conversation === null) {
          setStatus('error');
          setError('Konversation nicht gefunden.');
          return;
        }
        if (devices === null) {
          setStatus('error');
          setError(t('call.error.keyNegotiation'));
          return;
        }

        const conversationForKey = conversation;
        const devicesForKey = devices;

        keyConversationIdRef.current = nextConversationId;
        callConversationRef.current = conversationForKey;
        callDevicesRef.current = devicesForKey;
        epochRef.current = conversationForKey.keyEpoch;

        // Der Call-Key wird an ALLE Geräte der Konversation verteilt (Historie/
        // Control). Ein später beitretendes Mitglied hat ihn bereits → nutzen.
        // Nur ohne vorhandenen Key (erster Teilnehmer / neues Gerät ohne
        // Historie) wird ein neuer erzeugt; parallele Force-News divergieren.
        let callKey: { key: string; rotation: number };
        const existing = readCallKey(e2ee, nextConversationId, conversationForKey.keyEpoch);
        if (existing !== null) {
          // Late-Join/Historie: vorhandenen Key samt Rotation übernehmen.
          currentKeyRef.current = {
            key: existing.key,
            ownerUserId: existing.ownerUserId,
            rotation: existing.rotation,
          };
          updateKeyFingerprint(existing.key);
          callKey = { key: existing.key, rotation: existing.rotation };
        } else {
          // Deterministischer Owner: niedrigster Rang erzeugt sofort, höhere
          // Ränge warten (gedeckelt) auf den Key niedrigerer Ränge.
          const plan = callKeyWaitPlan(
            devicesForKey.map((device) => device.userId),
            ownerUserId,
          );
          let adopted: StoredCallKey | null = null;
          if (plan.waitMs > 0) {
            const waited = await waitForCallKey({
              getKey: () => readCallKey(e2ee, nextConversationId, conversationForKey.keyEpoch),
              wait: (ms) => sleep(ms),
              isCurrent,
              timeoutMs: plan.waitMs,
            });
            if (!isCurrent()) return;
            adopted = waited === null ? null : toStoredCallKey(waited, conversationForKey.keyEpoch);
          }

          if (adopted !== null) {
            currentKeyRef.current = {
              key: adopted.key,
              ownerUserId: adopted.ownerUserId,
              rotation: adopted.rotation,
            };
            updateKeyFingerprint(adopted.key);
            callKey = { key: adopted.key, rotation: adopted.rotation };
          } else {
            // Neuer Call: Rotation beginnt bei 0.
            let created;
            try {
              created = await e2ee.encryptCallKey({
                conversation: conversationForKey,
                devices: devicesForKey,
                ownerUserId,
                rotation: 0,
              });
            } catch {
              if (!isCurrent()) return;
              setStatus('error');
              setError(t('call.error.keyNegotiation'));
              return;
            }
            if (!isCurrent()) return;

            try {
              // Erst wenn ALLE Requests zugestellt sind, den Key lokal committen.
              for (const request of created.requests) {
                await apiClient.sendMessage(nextConversationId, request);
              }
            } catch {
              if (!isCurrent()) return;
              // Kein Commit, kein Connect → kein vergifteter Key.
              setStatus('error');
              setError(t('call.error.keyDelivery'));
              return;
            }
            if (!isCurrent()) return;

            const commitKey: CallKeyShape = { ...created.callKey, rotation: 0 };
            e2ee.commitCallKey(nextConversationId, commitKey);
            epochRef.current = created.callKey.epoch;

            await sleep(CALL_KEY_SETTLE_MS);
            if (!isCurrent()) return;
            const stored = readCallKey(e2ee, nextConversationId, created.callKey.epoch);
            const selected: CallKeyShape = stored ?? commitKey;
            currentKeyRef.current = {
              key: selected.key,
              ownerUserId: selected.ownerUserId,
              rotation: Math.max(rotationOf(selected), 0),
            };
            updateKeyFingerprint(selected.key);
            callKey = { key: selected.key, rotation: Math.max(rotationOf(selected), 0) };
          }
        }

        // Schwere Module erst im Call-Pfad laden; Chunk-Ladefehler sauber melden.
        let modules: CallMediaModules;
        try {
          modules = await loadCallModules();
        } catch {
          if (!isCurrent()) return;
          setStatus('error');
          setError(t('call.error.moduleLoad'));
          return;
        }
        if (!isCurrent()) return;
        livekitRef.current = modules.livekit;

        let session: CallSession;
        const callPreferences = currentPreferences().calls;
        try {
          session = await modules.CallSession.connect({
            url: rtc.url,
            token: rtc.token,
            useNoiseSuppression: callPreferences.noiseSuppression,
            rnnoiseAssets: RNNOISE_ASSETS,
            e2ee: { key: callKey.key, rotation: callKey.rotation, workerUrl: e2eeWorkerUrl },
          });
        } catch {
          if (!isCurrent()) return;
          void e2ee.clearCallKeys(nextConversationId).catch(() => undefined);
          keyConversationIdRef.current = null;
          currentKeyRef.current = null;
          setSframe(false);
          setStatus('error');
          setError('Sprachserver nicht erreichbar.');
          return;
        }

        // Ende/Unmount während `connect`: Session sofort entsorgen.
        if (!isCurrent()) {
          await session.disconnect().catch(() => undefined);
          return;
        }

        sessionRef.current = session;
        startedAtRef.current = Date.now();
        // Badge nur, wenn LiveKit SFrame tatsächlich als aktiv meldet.
        setSframe(session.e2eeEnabled);
        setScreenEncrypted(session.screenShareEncrypted);
        subscribeToSession(session);
        setParticipants(session.participants());

        // Mikrofon: bei fehlender Berechtigung ohne Mic starten.
        // „Stumm starten" überspringt das Aktivieren bewusst.
        if (callPreferences.startMuted) {
          setMicEnabled(false);
        } else {
          try {
            await session.setMicEnabled(true);
            if (!isCurrent()) {
              await session.disconnect().catch(() => undefined);
              return;
            }
            setMicEnabled(true);
          } catch {
            if (!isCurrent()) {
              await session.disconnect().catch(() => undefined);
              return;
            }
            setMicEnabled(false);
            setNotice('Kein Mikrofonzugriff – du nimmst ohne Mikrofon teil.');
          }
        }

        // Persistierte Geräte anwenden; nicht unterstützte Geräte/Ausgaben
        // fallen still auf den Browser-Default zurück.
        const preferredMic = callPreferences.micDeviceId;
        const preferredSpeaker = callPreferences.speakerDeviceId;
        if (preferredMic !== null) {
          try {
            await session.room.switchActiveDevice('audioinput', preferredMic);
          } catch {
            // Default-Gerät bleibt aktiv.
          }
        }
        if (preferredSpeaker !== null) {
          try {
            await session.room.switchActiveDevice('audiooutput', preferredSpeaker);
          } catch {
            // setSinkId/Output-Auswahl wird nicht überall unterstützt.
          }
        }

        // LiveKit aktiviert den Cryptor oft erst mit dem Mic-Publish.
        if (isCurrent()) setSframe(session.e2eeEnabled);

        void refreshDevices();
        try {
          const activeDeviceId = session.room.getActiveDevice('audioinput');
          if (activeDeviceId !== undefined) setActiveMicDeviceId(activeDeviceId);
        } catch {
          // optional
        }
        if (!isCurrent()) {
          await session.disconnect().catch(() => undefined);
          return;
        }
        setStatus('active');

        // Initial-Poll: bis ~5 s auf echte SFrame-Aktivierung warten.
        if (!session.e2eeEnabled) {
          void (async () => {
            const deadline = Date.now() + SFRAME_ACTIVATION_TIMEOUT_MS;
            while (Date.now() < deadline) {
              await sleep(SFRAME_POLL_INTERVAL_MS);
              if (!isCurrent()) return;
              if (session.e2eeEnabled) {
                setSframe(true);
                setNotice((current) =>
                  current === SFRAME_ACTIVATION_FAILED_NOTICE ? null : current,
                );
                return;
              }
            }
            if (!isCurrent()) return;
            setSframe(session.e2eeEnabled);
            if (!session.e2eeEnabled) setNotice(SFRAME_ACTIVATION_FAILED_NOTICE);
          })();
        }
      } finally {
        startingRef.current = false;
      }
    },
    [subscribeToSession, refreshDevices, e2ee, ownerUserId, updateKeyFingerprint],
  );

  // ── Signalisierung: ausgehend + Annehmen ────────────────────────────────

  /**
   * Neuer Anruf: zuerst `invite` (alle Geräte klingeln), Medien starten erst
   * bei `call.updated`/active. Ist bereits ein Anruf offen (z. B. zweites
   * Gerät, Gruppe), wird direkt beigetreten (bei `ringing` vorher `answer`).
   */
  const startOutgoingCall = useCallback(
    async (nextConversationId: string): Promise<void> => {
      if (statusRef.current !== 'idle' && statusRef.current !== 'error') return;
      if (outgoingRef.current !== null) return;
      if (!hasCallApi('inviteCall')) {
        await startCall(nextConversationId);
        return;
      }

      setError(null);
      setNotice(null);
      statusRef.current = 'ringing';
      setStatus('ringing');
      setConversationId(nextConversationId);

      const conversation =
        conversationsRef.current.find((item) => item.id === nextConversationId) ?? null;
      const title = callConversationTitle(conversation, ownerUserIdRef.current, 'Sprachchat');

      try {
        const call = await apiClient.inviteCall(nextConversationId);
        if (statusRef.current !== 'ringing') {
          // Während des Invite abgebrochen → serverseitig aufräumen.
          if (hasCallApi('endCall')) {
            void apiClient.endCall(call.id, 'cancelled').catch(() => undefined);
          }
          return;
        }
        outgoingRef.current = { call, conversationTitle: title };
        setOutgoingCall({ call, conversationTitle: title });
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 409) {
          // Offener Anruf in dieser Konversation: beitreten statt doppelt starten.
          let open: CallSummary | null = null;
          if (hasCallApi('callHistory')) {
            // Kurz nachfassen: parallele Invites sind ggf. noch nicht sichtbar.
            for (let attempt = 0; attempt < 3 && open === null; attempt += 1) {
              if (attempt > 0) await sleep(250);
              try {
                const calls = await apiClient.callHistory({ limit: 20 });
                open =
                  calls.find(
                    (item) =>
                      item.conversationId === nextConversationId &&
                      (item.state === 'ringing' || item.state === 'active'),
                  ) ?? null;
              } catch {
                open = null;
              }
            }
          }
          statusRef.current = 'idle';
          setStatus('idle');
          if (open !== null) {
            activeCallIdRef.current = open.id;
            setConversationId(nextConversationId);
            let joinedCall: CallSummary = open;
            if (open.state === 'ringing' && hasCallApi('answerCall')) {
              try {
                joinedCall = await apiClient.answerCall(open.id);
              } catch {
                // Läuft bereits aktiv (Race) → direkter Beitritt.
              }
            }
            activeCallRef.current = joinedCall;
            setActiveCall(joinedCall);
            await startCall(nextConversationId);
            if ((statusRef.current as CallStatus) === 'error') {
              activeCallIdRef.current = null;
              activeCallRef.current = null;
              setActiveCall(null);
            }
            return;
          }
          setConversationId(null);
          setNotice(t('call.notice.alreadyRinging'));
          return;
        }

        // Ältere Server ohne Signalisierung: bestehender Direktstart bleibt.
        if (cause instanceof ApiError && (cause.status === 404 || cause.status === 405)) {
          statusRef.current = 'idle';
          setStatus('idle');
          setConversationId(null);
          await startCall(nextConversationId);
          return;
        }

        resetCallState(
          'error',
          callFailureMessage(cause, t('call.error.startFailed')),
        );
      }
    },
    [resetCallState, startCall],
  );

  const acceptIncomingCall = useCallback(async (): Promise<void> => {
    const current = incomingRef.current;
    if (current === null) return;
    if (statusRef.current !== 'idle' && statusRef.current !== 'error') {
      await declineIncomingCall({ busy: true });
      return;
    }
    if (!hasCallApi('answerCall')) {
      await declineIncomingCall();
      setNotice(t('call.error.unavailable'));
      return;
    }

    const call = current.call;
    dismissIncomingCall(null);
    setError(null);
    setNotice(null);
    try {
      const answered = await apiClient.answerCall(call.id);
      activeCallIdRef.current = call.id;
      activeCallRef.current = answered;
      setActiveCall(answered);
      const select = chatRef.current.selectConversation;
      if (typeof select === 'function') {
        select.call(chatRef.current, call.conversationId);
      }
      await startCall(call.conversationId);
      if ((statusRef.current as CallStatus) === 'error') {
        activeCallIdRef.current = null;
        activeCallRef.current = null;
        setActiveCall(null);
      }
    } catch (cause) {
      activeCallIdRef.current = null;
      activeCallRef.current = null;
      setActiveCall(null);
      setNotice(callFailureMessage(cause, t('call.error.acceptFailed')));
    }
  }, [declineIncomingCall, dismissIncomingCall, startCall]);

  const finishOutgoingCall = useCallback(
    (message: string | null): void => {
      const hadOutgoing = outgoingRef.current !== null;
      outgoingRef.current = null;
      setOutgoingCall(null);
      if (hadOutgoing || statusRef.current === 'ringing') {
        resetCallState('idle', null);
        setConversationId(null);
      }
      if (message !== null) setNotice(message);
    },
    [resetCallState],
  );

  // ── Key-Watch (parallele Keys / Late-Join-Rotationen) ──────────────────

  useEffect(() => {
    if (status !== 'active') return;
    const timer = setInterval(() => {
      if (rekeyingRef.current) return;
      const session = sessionRef.current;
      if (session === null) return;

      // Echten LiveKit-Status nachziehen (Cryptor wird oft erst nach Mic aktiv).
      const enabled = session.e2eeEnabled;
      setSframe((current) => (current === enabled ? current : enabled));
      if (enabled) {
        setNotice((current) => (current === SFRAME_ACTIVATION_FAILED_NOTICE ? null : current));
      }
      const screen = session.screenShareEncrypted;
      setScreenEncrypted((current) => (current === screen ? current : screen));
      refreshRemoteEncryption(session.room);

      const keyConversationId = keyConversationIdRef.current;
      const e2eeInstance = e2eeRef.current;
      const epoch = epochRef.current;
      if (keyConversationId === null || e2eeInstance === null || epoch === null) return;

      const next = readCallKey(e2eeInstance, keyConversationId, epoch);
      if (next === null) return;
      const current = currentKeyRef.current;
      if (
        current !== null &&
        current.key === next.key &&
        current.ownerUserId === next.ownerUserId &&
        current.rotation === next.rotation
      ) {
        return;
      }

      // Sofort als „angewendet" markieren, damit der Watch nicht spammt.
      currentKeyRef.current = {
        key: next.key,
        ownerUserId: next.ownerUserId,
        rotation: next.rotation,
      };
      updateKeyFingerprint(next.key);
      void session
        .setE2EEKey(next.key, next.rotation)
        .then(() => setSframe(session.e2eeEnabled))
        .catch(() => {
          setSframe(false);
          setNotice('SFrame-Entschlüsselung fehlgeschlagen');
        });
    }, KEY_WATCH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [status, updateKeyFingerprint, refreshRemoteEncryption]);

  // ── Steuerung ──────────────────────────────────────────────────────────

  const endCall = useCallback(async (): Promise<void> => {
    endingRef.current = true;
    startGenRef.current += 1;
    startingRef.current = false;
    ringtone.stop();
    const outgoing = outgoingRef.current;
    const activeId = activeCallIdRef.current;
    const session = sessionRef.current;

    // Gruppe: „Verlassen" trennt nur dieses Gerät (kein API-`end`), damit die
    // übrigen Teilnehmer im Call bleiben und die Leave-Key-Rotation greift.
    // 1:1 beendet den Anruf weiterhin für beide Seiten.
    const activeConversationId = conversationIdRef.current;
    const conversation =
      conversationsRef.current.find((item) => item.id === activeConversationId) ??
      callConversationRef.current;
    const isGroupCall = conversation?.kind === 'group';
    // Letzter Gruppen-Teilnehmer? Dann serverseitig aufräumen (sonst bleibt der
    // Call `active` und blockiert neue Anrufe). Bei verbleibenden Remotes nur
    // lokal trennen — die Key-Rotation läuft dort weiter.
    const remoteCount = session?.room.remoteParticipants.size ?? 0;
    const endActiveForAll = activeId !== null && (!isGroupCall || remoteCount === 0);

    resetCallState('idle', null);
    setConversationId(null);

    // Signalisierung best-effort beenden (UI ist bereits geschlossen).
    if (hasCallApi('endCall')) {
      if (outgoing !== null) {
        // Ausgehendes Klingeln abbrechen — auch in Gruppen, damit es aufhört.
        void apiClient.endCall(outgoing.call.id, 'cancelled').catch(() => undefined);
      } else if (activeId !== null && endActiveForAll) {
        void apiClient.endCall(activeId, 'ended').catch(() => undefined);
      }
    }

    if (session) {
      try {
        await session.disconnect();
      } catch {
        // Teardown best-effort.
      }
    }
    endingRef.current = false;
  }, [resetCallState]);

  /** Gruppe: Initiator kann den Call für alle beenden (API-`end`). */
  const endCallForAll = useCallback(async (): Promise<void> => {
    const call = activeCallRef.current;
    if (call === null) return;
    // Server-Ende nicht doppelt auslösen, wenn parallel `call.ended` eintrifft.
    if (activeCallIdRef.current === call.id) activeCallIdRef.current = null;
    if (hasCallApi('endCall')) {
      try {
        await apiClient.endCall(call.id, 'ended');
      } catch {
        // Lokal trotzdem verlassen; Server-Sweep/Ende räumt ggf. nach.
      }
    }
    await endCall();
  }, [endCall]);

  const activeConversation =
    conversationId === null
      ? null
      : (conversations.find((item) => item.id === conversationId) ??
        callConversationRef.current);
  const canEndCallForAll =
    status === 'active' &&
    activeConversation?.kind === 'group' &&
    activeCall !== null &&
    ownerUserId !== null &&
    activeCall.initiatorUserId === ownerUserId;

  // ── WS-/Push-Signalisierung ────────────────────────────────────────────

  const handleSignalingMessage = useCallback(
    (message: WsServerMessage): void => {
      if (message.type === 'call.invite') {
        ringIncomingCall(message.call);
        return;
      }

      if (message.type === 'call.updated') {
        const call = message.call;
        if (outgoingRef.current?.call.id === call.id) {
          if (call.state === 'active') {
            outgoingRef.current = null;
            setOutgoingCall(null);
            activeCallIdRef.current = call.id;
            activeCallRef.current = call;
            setActiveCall(call);
            statusRef.current = 'idle';
            setStatus('idle');
            setConversationId(call.conversationId);
            void startCall(call.conversationId);
          } else if (call.state !== 'ringing') {
            finishOutgoingCall(callEndNotice(call.endReason ?? call.state));
          }
          return;
        }

        if (incomingRef.current?.call.id === call.id) {
          // Anderes Gerät hat angenommen/abgelehnt → Karte schließen.
          if (call.state !== 'ringing') dismissIncomingCall(null);
          return;
        }

        if (
          activeCallIdRef.current === call.id &&
          call.state !== 'active' &&
          call.state !== 'ringing'
        ) {
          activeCallIdRef.current = null;
          void endCall();
          setNotice(callEndNotice(call.endReason ?? call.state));
        }
        return;
      }

      if (message.type === 'call.ended') {
        if (outgoingRef.current?.call.id === message.callId) {
          finishOutgoingCall(callEndNotice(message.reason));
          return;
        }
        if (incomingRef.current?.call.id === message.callId) {
          dismissIncomingCall(null);
          return;
        }
        if (activeCallIdRef.current === message.callId) {
          activeCallIdRef.current = null;
          void endCall();
          setNotice(callEndNotice(message.reason));
        }
      }
    },
    [dismissIncomingCall, endCall, finishOutgoingCall, ringIncomingCall, startCall],
  );
  signalHandlerRef.current = handleSignalingMessage;

  /**
   * Service-Worker-Klick/Aktion: Konversation öffnen, bei `call` Klingel-UI
   * zeigen. `accept`/`decline` aus der Benachrichtigung beantworten den Anruf.
   */
  const handleNotificationClick = useCallback(
    (data: unknown, action: string = ''): void => {
      if (typeof data !== 'object' || data === null) return;
      const record = data as { type?: unknown; callId?: unknown; conversationId?: unknown };
      const targetConversationId =
        typeof record.conversationId === 'string' ? record.conversationId : null;
      if (targetConversationId !== null) {
        const select = chatRef.current.selectConversation;
        if (typeof select === 'function') select.call(chatRef.current, targetConversationId);
      }

      const callId = typeof record.callId === 'string' ? record.callId : null;

      if (record.type !== 'call' || callId === null) return;

      if (action === 'accept') {
        // Klingelt genau dieser Anruf, direkt annehmen.
        if (incomingRef.current?.call.id === callId) {
          void acceptIncomingCall();
          return;
        }
        // Sonst erst laden und dann annehmen (kalter Push-Klick).
        if (!hasCallApi('callHistory')) return;
        void apiClient
          .callHistory({ limit: 20 })
          .then(async (calls) => {
            const call = calls.find((item) => item.id === callId);
            if (call === undefined) return;
            ringIncomingCall(call);
            await acceptIncomingCall();
          })
          .catch(() => undefined);
        return;
      }

      if (action === 'decline') {
        if (incomingRef.current?.call.id === callId) {
          void declineIncomingCall({});
          return;
        }
        if (!hasCallApi('declineCall')) return;
        void apiClient.declineCall(callId).catch(() => undefined);
        return;
      }

      if (
        targetConversationId === null ||
        incomingRef.current?.call.id === callId ||
        outgoingRef.current?.call.id === callId ||
        activeCallIdRef.current === callId ||
        !hasCallApi('callHistory')
      ) {
        return;
      }

      void apiClient
        .callHistory({ limit: 50 })
        .then((calls) => {
          const call = calls.find((item) => item.id === callId);
          if (call !== undefined) ringIncomingCall(call);
        })
        .catch(() => undefined);
    },
    [acceptIncomingCall, declineIncomingCall, ringIncomingCall],
  );
  notificationHandlerRef.current = handleNotificationClick;

  // Bestehender WebSocket: keine zweite Verbindung, nur `call.*` mitlesen.
  useEffect(() => {
    const subscribe = chat.subscribeEvents;
    if (typeof subscribe !== 'function') return undefined;
    return subscribe((message) => signalHandlerRef.current(message));
  }, [chat.subscribeEvents]);

  // Nach Reload/kaltem Push-Klick: offenen Klingel-Anruf per REST nachladen.
  useEffect(() => {
    if (ownerUserId === null || !hasCallApi('callHistory')) return undefined;
    let cancelled = false;
    void apiClient
      .callHistory({ limit: 10 })
      .then((calls) => {
        if (cancelled) return;
        const ringing = calls.find(
          (call) =>
            shouldRingForInvite(call) &&
            call.id !== outgoingRef.current?.call.id &&
            call.id !== activeCallIdRef.current,
        );
        if (ringing !== undefined) ringIncomingCall(ringing);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ownerUserId, ringIncomingCall]);

  // Service-Worker-Meldungen: Klick und Aktionen (accept/decline).
  useEffect(
    () =>
      subscribeNotificationMessages((message) => {
        if (message.dataType !== 'call') return;
        notificationHandlerRef.current(message.data, message.action);
      }),
    [],
  );

  // Countdown: nach 60 s (Server-Timeout) verschwindet die Klingel-UI.
  useEffect(() => {
    if (incomingCall === null) {
      setIncomingRemainingMs(0);
      return undefined;
    }
    const update = (): void => {
      const remaining = incomingCallRemainingMs(incomingCall.call);
      setIncomingRemainingMs(remaining);
      if (remaining <= 0) {
        ringtone.stop();
        incomingRef.current = null;
        setIncomingCall(null);
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [incomingCall]);

  // Klingelton: startet/stoppt mit Karte bzw. Stummschaltung.
  useEffect(() => {
    if (incomingCall === null || ringtoneMuted) {
      ringtone.stop();
      return undefined;
    }
    void ringtone.start();
    return () => {
      ringtone.stop();
    };
  }, [incomingCall, ringtoneMuted]);

  const toggleRingtoneMuted = useCallback((): void => {
    const next = !ringtoneMutedRef.current;
    ringtoneMutedRef.current = next;
    setRingtoneMuted(next);
    writeMuteRingtone(next);
    if (next) {
      ringtone.stop();
    } else if (incomingRef.current !== null) {
      void ringtone.start();
    }
  }, []);

  const clearNotice = useCallback((): void => {
    setNotice(null);
  }, []);

  const toggleMic = useCallback(async (): Promise<void> => {
    const session = sessionRef.current;
    if (!session) return;
    if (micEnabled) {
      try {
        await session.setMicEnabled(false);
      } finally {
        setMicEnabled(false);
      }
      return;
    }
    try {
      await session.setMicEnabled(true);
      const preferredMic = currentPreferences().calls.micDeviceId;
      if (preferredMic !== null) {
        await session.room.switchActiveDevice('audioinput', preferredMic).catch(() => undefined);
      }
      setMicEnabled(true);
      setNotice(null);
    } catch {
      setNotice('Kein Mikrofonzugriff – bitte Berechtigung erteilen.');
    }
  }, [micEnabled]);

  const setScreenShareMode = useCallback(
    async (mode: 'text' | 'motion' | null): Promise<void> => {
      const session = sessionRef.current;
      if (!session) return;
      const current = screenShare;
      const next = mode === null ? 'off' : nextScreenShare(current, mode);
      try {
        if (next === 'off') {
          await session.setScreenShare(current === 'motion' ? 'motion' : 'text', false);
          setScreenShare('off');
          setScreenEncrypted(session.screenShareEncrypted);
        } else {
          await session.setScreenShare(next, true);
          // UI-State erst nach Erfolg (auch bei Moduswechsel Stop+Restart).
          setScreenShare(next);
          setScreenEncrypted(session.screenShareEncrypted);
        }
      } catch {
        // Media-Schicht hat bei Fehlern bereits gestoppt → UI ehrlich auf „off".
        setScreenShare('off');
        setScreenEncrypted(false);
        setNotice('Screen-Share konnte nicht gestartet werden.');
      }
    },
    [screenShare],
  );

  const selectMicDevice = useCallback(async (deviceId: string): Promise<void> => {
    const session = sessionRef.current;
    if (!session) return;
    try {
      await session.room.switchActiveDevice('audioinput', deviceId);
      setActiveMicDeviceId(deviceId);
    } catch {
      setNotice('Mikrofonwechsel fehlgeschlagen.');
    }
  }, []);

  // ── Epoch-Wechsel (Device-/Session-Revoke, Mitglied entfernt) ──────────
  const activeCallEpoch =
    conversationId !== null
      ? (conversations.find((item) => item.id === conversationId)?.keyEpoch ?? null)
      : null;
  useEffect(() => {
    if (status !== 'active' || activeCallEpoch === null) return;
    const currentEpoch = epochRef.current;
    if (currentEpoch === null || currentEpoch === activeCallEpoch) return;
    void rekey();
  }, [activeCallEpoch, status, rekey]);

  // ── Diagnose (vorhandene WebRTC-Stats, best-effort) ─────────────────────

  useEffect(() => {
    if (status !== 'active') {
      setDiagnostics(null);
      return;
    }
    let cancelled = false;

    const update = async (): Promise<void> => {
      const session = sessionRef.current;
      if (session === null || cancelled) return;
      // LiveKit legt die PeerConnections intern ab; nur lesen, nie verändern.
      const manager = (
        session.room as unknown as {
          engine?: {
            pcManager?: {
              publisher?: { getStats?: () => Promise<RTCStatsReport> } | undefined;
              subscriber?: { getStats?: () => Promise<RTCStatsReport> } | undefined;
            };
          };
        }
      ).engine?.pcManager;
      if (manager === undefined) return;
      try {
        const reports = await Promise.all([
          manager.publisher?.getStats !== undefined
            ? manager.publisher.getStats()
            : Promise.resolve(null),
          manager.subscriber?.getStats !== undefined
            ? manager.subscriber.getStats()
            : Promise.resolve(null),
        ]);
        if (cancelled) return;
        setDiagnostics(parseCallDiagnostics(reports));
      } catch {
        if (!cancelled) setDiagnostics(null);
      }
    };

    void update();
    const timer = setInterval(() => void update(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [status]);

  // ── Dauer ───────────────────────────────────────────────────────────────

  useEffect(() => {
    if (status !== 'active') return;
    const update = (): void => {
      setDurationMs(startedAtRef.current === null ? 0 : Date.now() - startedAtRef.current);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [status]);

  // ── Unmount ─────────────────────────────────────────────────────────────

  useEffect(
    () => () => {
      startGenRef.current += 1;
      // Erasure: Call-Keys beim Unmount verwerfen.
      const keyConversationId = keyConversationIdRef.current;
      if (keyConversationId !== null) {
        void e2eeRef.current?.clearCallKeys(keyConversationId).catch(() => undefined);
      }
      keyConversationIdRef.current = null;
      currentKeyRef.current = null;
      epochRef.current = null;
      rekeyingRef.current = false;
      rekeyQueuedRef.current = false;
      cleanupSubscriptions();
      detachAllAudio();
      void sessionRef.current?.disconnect().catch(() => undefined);
    },
    [cleanupSubscriptions, detachAllAudio],
  );

  return {
    status,
    error,
    notice,
    conversationId,
    participants,
    micEnabled,
    screenShare,
    quality,
    durationMs,
    durationLabel: formatDuration(durationMs),
    micDevices,
    activeMicDeviceId,
    remoteScreen,
    sframe,
    keyFingerprint: keyFingerprintValue,
    screenEncrypted,
    remoteEncryption,
    diagnostics,
    incomingCall,
    incomingRemainingMs,
    ringtoneMuted,
    outgoingCall,
    canEndCallForAll,
    endCallForAll,
    startCall,
    startOutgoingCall,
    acceptIncomingCall,
    declineIncomingCall,
    toggleRingtoneMuted,
    clearNotice,
    endCall,
    toggleMic,
    setScreenShareMode,
    selectMicDevice,
    refreshDevices,
    clearError: () => setError(null),
  };
}
