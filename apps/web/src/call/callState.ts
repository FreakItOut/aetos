/**
 * Pure Call-Logik (testbar, ohne Browser/LiveKit): Teilnehmer, Speaking,
 * Mute, Screen-Share-Toggle, Qualitäts-Mapping, Dauerformat, Startbarkeit.
 */
import { messagesFor, type Language } from '../i18n/I18nProvider';

export type CallStatus = 'idle' | 'ringing' | 'connecting' | 'active' | 'error';
export type CallQuality = 'excellent' | 'good' | 'poor' | 'unknown';
export type ScreenShareMode = 'off' | 'text' | 'motion';

export interface CallParticipantState {
  identity: string;
  name: string;
  isSpeaking: boolean;
}

/** Teilnehmer hinzufügen bzw. aktualisieren (Dedupe per identity). */
export function addParticipant(
  participants: readonly CallParticipantState[],
  participant: CallParticipantState,
): CallParticipantState[] {
  const rest = participants.filter((entry) => entry.identity !== participant.identity);
  return [...rest, participant];
}

/** Teilnehmer entfernen. */
export function removeParticipant(
  participants: readonly CallParticipantState[],
  identity: string,
): CallParticipantState[] {
  return participants.filter((entry) => entry.identity !== identity);
}

/** Speaking-Flag eines Teilnehmers setzen. */
export function setSpeaking(
  participants: readonly CallParticipantState[],
  identity: string,
  isSpeaking: boolean,
): CallParticipantState[] {
  return participants.map((entry) => (entry.identity === identity ? { ...entry, isSpeaking } : entry));
}

/** Speaking-Flags aus der Liste aktiver Sprecher neu berechnen. */
export function setActiveSpeakers(
  participants: readonly CallParticipantState[],
  speakingIdentities: readonly string[],
): CallParticipantState[] {
  const speaking = new Set(speakingIdentities);
  return participants.map((entry) => ({ ...entry, isSpeaking: speaking.has(entry.identity) }));
}

/** Mute umschalten. */
export function toggleMute(micEnabled: boolean): boolean {
  return !micEnabled;
}

/** Screen-Share-Anforderung: gleicher Modus → aus, sonst umschalten. */
export function nextScreenShare(current: ScreenShareMode, requested: Exclude<ScreenShareMode, 'off'>): ScreenShareMode {
  return current === requested ? 'off' : requested;
}

/** LiveKit `ConnectionQuality` (excellent|good|poor|lost|unknown) mappen. */
export function mapQuality(input: unknown): CallQuality {
  const value = typeof input === 'string' ? input.toLowerCase() : '';
  if (value === 'excellent') return 'excellent';
  if (value === 'good') return 'good';
  if (value === 'poor' || value === 'lost') return 'poor';
  return 'unknown';
}

/** Dauer als `M:SS` bzw. `H:MM:SS` (ab einer Stunde). */
export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`;
  return `${minutes}:${ss}`;
}

/**
 * Darf jetzt ein Call gestartet werden? Nur aus `idle`/`error` und mit
 * Konversation (kein Doppelstart aus `connecting`/`active`).
 */
export function canStartCall(status: CallStatus, conversationId: string | null): boolean {
  if (conversationId === null) return false;
  return status === 'idle' || status === 'error';
}

// ── SFrame-Call-Key-Aushandlung ────────────────────────────────────────────

/** Wartezeit, in der ein parallel erzeugter Call-Key eintreffen kann. */
export const CALL_KEY_SETTLE_MS = 3000;

/** Warte-Slot pro Rang: höherer Rang wartet länger auf den Key niedrigerer Ränge. */
export const CALL_KEY_OWNER_WAIT_MS = 1500;
/** Poll-Intervall für den Rank-Wait. */
export const CALL_KEY_POLL_INTERVAL_MS = 100;
/** Harte Obergrenze des Rank-Waits unabhängig von der Mitgliederzahl. */
export const CALL_KEY_RANK_WAIT_MAX_MS = 5000;

/**
 * Deterministischer Owner-Rang: eindeutige User-IDs lexikografisch sortiert;
 * unbekannter Nutzer erhält den letzten Rang.
 */
export function callKeyRank(deviceUserIds: readonly string[], userId: string): number {
  const unique = [...new Set(deviceUserIds)].sort();
  const index = unique.indexOf(userId);
  return index === -1 ? unique.length : index;
}

export interface CallKeyWaitPlan {
  rank: number;
  waitMs: number;
}

export function callKeyWaitPlan(
  deviceUserIds: readonly string[],
  userId: string,
  ownerWaitMs: number = CALL_KEY_OWNER_WAIT_MS,
): CallKeyWaitPlan {
  const rank = callKeyRank(deviceUserIds, userId);
  return { rank, waitMs: Math.min(rank * ownerWaitMs, CALL_KEY_RANK_WAIT_MAX_MS) };
}

/**
 * LiveKit-Identity ist `${userId}:${deviceId}` (ein Gerät = ein Teilnehmer).
 * Tolerant gegenüber reinen User-IDs (ältere Sessions/Tests).
 */
export function identityBelongsToUser(identity: string, userId: string): boolean {
  if (userId.length === 0) return false;
  return identity === userId || identity.startsWith(`${userId}:`);
}

// ── Remote-SFrame-Status ──────────────────────────────────────────────────

/** Ergebnis der Remote-Verschlüsselungsprüfung. */
export type RemoteEncryption = 'all' | 'partial' | 'unknown';

export interface RemotePublicationLike {
  isEncrypted?: boolean | undefined;
  track?: unknown;
}

export interface RemoteParticipantLike {
  trackPublications: Iterable<RemotePublicationLike>;
}

/**
 * Prüft die abonnierten Remote-Tracks: alle verschlüsselt = `all`, mindestens
 * einer unverschlüsselt = `partial`, keine prüfbaren Tracks = `unknown`.
 */
export function remoteEncryptionState(participants: Iterable<RemoteParticipantLike>): RemoteEncryption {
  let publications = 0;
  let unencrypted = 0;
  for (const participant of participants) {
    for (const publication of participant.trackPublications) {
      if (publication.track === null || publication.track === undefined) continue;
      publications += 1;
      if (publication.isEncrypted === false) unencrypted += 1;
    }
  }
  if (publications === 0) return 'unknown';
  return unencrypted > 0 ? 'partial' : 'all';
}

/** Wartet bis zu `timeoutMs` auf einen Call-Key (Poll); `isCurrent` bricht ab. */export async function waitForCallKey(input: {
  getKey: () => CallKeyLike | null;
  wait: (ms: number) => Promise<void>;
  isCurrent: () => boolean;
  timeoutMs: number;
  intervalMs?: number | undefined;
}): Promise<CallKeyLike | null> {
  if (input.timeoutMs <= 0) return input.getKey();
  const interval = Math.max(1, input.intervalMs ?? CALL_KEY_POLL_INTERVAL_MS);
  const deadline = Date.now() + input.timeoutMs;

  while (Date.now() < deadline) {
    if (!input.isCurrent()) return null;
    const key = input.getKey();
    if (key !== null) return key;
    const remaining = deadline - Date.now();
    await input.wait(Math.max(1, Math.min(interval, remaining)));
  }
  if (!input.isCurrent()) return null;
  return input.getKey();
}

/** Intervall des Call-Key-Watch (parallele Keys / Late-Join-Rotationen). */
export const KEY_WATCH_INTERVAL_MS = 1000;

/**
 * LiveKit setzt `localParticipant.isE2EEEnabled` oft erst nach Mic-Publish/
 * Cryptor-Aktivierung. Bis zu dieser Zeit pollen wir den echten Status.
 */
export const SFRAME_ACTIVATION_TIMEOUT_MS = 5000;
export const SFRAME_POLL_INTERVAL_MS = 100;
export const SFRAME_ACTIVATION_FAILED_NOTICE = 'SFrame-E2EE konnte nicht aktiviert werden';

export interface CallKeyLike {
  key: string;
  ownerUserId: string;
  expiresAt: number;
  /** Rotationszähler (SDK: höchste Rotation gewinnt, Tie niedrigster Owner). */
  rotation?: number | undefined;
}

/**
 * Kurzer Key-Fingerprint (SHA-256, erste 8 Hex-Zeichen) für die
 * Agreement-Anzeige — kein Key-Leak.
 */
export async function keyFingerprint(key: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 8);
}

/** Qualitäts-Label (Default Deutsch, optional Englisch). */
export function qualityLabel(quality: CallQuality, language: Language = 'de'): string {
  const messages = messagesFor(language);
  switch (quality) {
    case 'excellent':
      return messages['call.quality.excellent'];
    case 'good':
      return messages['call.quality.good'];
    case 'poor':
      return messages['call.quality.poor'];
    case 'unknown':
      return messages['call.quality.unknown'];
  }
}
