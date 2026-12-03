import { z } from 'zod';
import {
  base64UrlSchema,
  uuidSchema,
  type ChatMessage,
  type ConversationDevice,
  type ConversationSummary,
  type MessageKind,
  type SendMessageRequest,
} from '@nexus/protocol';
import {
  CryptoError,
  DoubleRatchetSession,
  NexusKeyStore,
  SenderKeyState,
  base64UrlToBytes,
  bytesToBase64Url,
  computeSafetyNumber,
  createIdentity,
  createInboundSession,
  createOutboundSession,
  decodeFileKey,
  decryptFileBytes,
  deserializeHeader,
  deserializeInitialMessage,
  deviceKeyUploadToApi,
  encodeFileKey,
  encryptFileBytes,
  fingerprint,
  generateOneTimePrekeys,
  generateSignedPrekey,
  prekeyBundleFromApi,
  ratchetStateSchema,
  sealKeyBackup,
  openKeyBackup,
  serializeHeader,
  serializeInitialMessage,
  randomBytes,
  sha256Hash,
  senderKeyMessageFromJson,
  senderKeyMessageToJson,
  utf8Decode,
  utf8Encode,
  concatBytes,
  type IdentityKeyPair,
  type KeyValueStore,
  type OneTimePrekeyPair,
  type PrekeyBundlePublic,
  type RatchetState,
  type SenderKeyStateSnapshot,
  type SignedPrekeyPair,
} from '@nexus/crypto';
import type { ApiClient } from './api';

// ────────────────────────────────────────────────────────────────────────
// Öffentlicher Vertrag
// ────────────────────────────────────────────────────────────────────────

export interface NexusE2EEOptions {
  api: ApiClient;
  /** IndexedDbStore (Browser) / MemoryStore (Tests) aus @nexus/crypto. */
  backend: KeyValueStore;
  /** 32 B Master-Key (Argon2id/OS-Keychain — außerhalb des SDK erzeugt). */
  masterKey: Uint8Array;
  /**
   * Obergrenze für den entschlüsselten Plaintext-Cache (Default 2000).
   * Hauptsächlich für Tests/enge Speicherbudgets gedacht.
   */
  plaintextCacheLimit?: number;
}

export interface FileReference {
  attachmentId: string;
  /** encodeFileKey(...) */
  fileKey: string;
  name: string;
  mime: string;
  size: number;
  chunkCount: number;
}

/** SFrame-Call-Key: 32 zufällige Bytes (base64url), pro Konversation/Epoche. */
export interface CallKey {
  key: string;
  epoch: number;
  ownerUserId: string;
  expiresAt: number;
  /** Rotationszähler; höchste Rotation gewinnt (Revoke/Owner-Leave-Rekey). */
  rotation: number;
}

interface StoredCallKey extends CallKey {
  conversationId: string;
}

export type OutgoingPayload =
  | { type: 'text'; body: string; replyToMessageId?: string | null }
  | { type: 'file'; caption?: string | null; attachments: FileReference[] }
  | { type: 'reaction'; targetMessageId: string; emoji: string; action: 'add' | 'remove' }
  | { type: 'edit'; targetMessageId: string; body: string }
  | { type: 'delete'; targetMessageId: string }
  | {
      type: 'call_key';
      key: string;
      epoch: number;
      ownerUserId: string;
      expiresAt: number;
      rotation: number;
    };

export interface EncryptForConversationInput {
  conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>;
  devices: ConversationDevice[];
  payload: OutgoingPayload;
}

export interface EncryptForConversationResult {
  /** 1–2 Requests in Sendereihenfolge (bei Gruppen: erst Key-Distribution, dann Inhalt). */
  requests: SendMessageRequest[];
  local: { clientId: string; kind: MessageKind; payload: OutgoingPayload };
}

export type DecryptedEvent =
  | {
      type: 'text';
      message: ChatMessage;
      body: string;
      replyToMessageId: string | null;
      clientId: string | null;
    }
  | {
      type: 'file';
      message: ChatMessage;
      caption: string | null;
      attachments: FileReference[];
      clientId: string | null;
    }
  | {
      type: 'reaction';
      message: ChatMessage;
      targetMessageId: string;
      emoji: string;
      action: 'add' | 'remove';
    }
  | { type: 'edit'; message: ChatMessage; targetMessageId: string; body: string }
  | { type: 'delete'; message: ChatMessage; targetMessageId: string }
  | { type: 'key_distribution'; message: ChatMessage; groupId: string; epoch: number }
  | {
      type: 'call_key';
      message: ChatMessage;
      key: string;
      epoch: number;
      ownerUserId: string;
      expiresAt: number;
      rotation: number;
    }
  | { type: 'undecryptable'; message: ChatMessage; reason: string };

export type E2EEErrorCode =
  | 'not_bootstrapped'
  | 'no_keys'
  | 'missing_bundle'
  | 'undecryptable'
  | 'unknown_sender_key'
  | 'invalid_message';

export class E2EEError extends Error {
  readonly code: E2EEErrorCode;

  constructor(code: E2EEErrorCode, message: string) {
    super(message);
    this.name = 'E2EEError';
    this.code = code;
  }
}

// ────────────────────────────────────────────────────────────────────────
// Interne Typen
// ────────────────────────────────────────────────────────────────────────

const SIGNED_PREKEY_ID = 1;
const INITIAL_ONE_TIME_PREKEYS = 100;
const ONE_TIME_PREKEY_REFILL_THRESHOLD = 20;
const ONE_TIME_PREKEY_REFILL_COUNT = 100;
const DEFAULT_CHUNK_SIZE = 1024 * 1024;
const OWN_RECEIVER_SUFFIX = '|selfrecv';
const REGISTRATION_ID_META = 'registrationId';
const REGISTRATION_ID_MAX = 2_147_483_647;
const PLAINTEXT_CACHE_PREFIX = 'plaintext/';
const DEFAULT_PLAINTEXT_CACHE_LIMIT = 2_000;
/** SFrame-Call-Key läuft nach 6 h ab (konfigurierbar, 1 min … 24 h). */
const DEFAULT_CALL_KEY_TTL_MS = 6 * 60 * 60 * 1000;
const MIN_CALL_KEY_TTL_MS = 60 * 1000;
const MAX_CALL_KEY_TTL_MS = 24 * 60 * 60 * 1000;
const CALL_KEY_BYTES = 32;
/** Max. gleichzeitige Key-Eigentümer pro (Konversation, Epoche). */
const MAX_CALL_KEYS_PER_EPOCH = 32;
/** Absolutes Cap für den Rotationszähler (Schutz vor Übergrößen). */
const MAX_CALL_KEY_ROTATION = 1_000_000;

/**
 * Einträge, die ein Key-Backup enthalten darf: Verlauf (Plaintext-Cache) und
 * Gruppen-Sender-Keys. **Keine** `session/`-Einträge — Ratchet-Sessions sind an
 * das eigene Gerät gebunden; Gerät B baut sie mit Prekey neu auf (X3DH).
 */
export const KEY_BACKUP_PREFIXES = ['plaintext/', 'senderkey/'] as const;

export interface KeyBackupRestoreResult {
  imported: number;
  skipped: number;
}

interface ConversationRef {
  id: string;
  kind: ConversationSummary['kind'];
  keyEpoch: number;
}

/** Session-State im Store unter `session/<peerDeviceId>`. */
const sessionStateSchema = z.object({
  ratchet: ratchetStateSchema,
  pendingInitialMessage: z.string().nullable(),
  peerIdentitySigningPublicKey: z.string(),
});
type SessionState = z.infer<typeof sessionStateSchema>;

// ── Entschlüsselter Inner-Payload (E2EE-Client-Vertrag, PROTOCOL §11) ────

const clientFields = {
  clientId: z.string().nullable().optional(),
  sentAt: z.number().optional(),
};

export const fileReferenceSchema = z.object({
  attachmentId: z.string().min(1),
  fileKey: z.string().min(1),
  name: z.string(),
  mime: z.string(),
  size: z.number().int().min(0),
  chunkCount: z.number().int().min(1),
});

const senderKeyDistributionSchema = z.object({
  chainKey: base64UrlSchema,
  signingPublicKey: base64UrlSchema,
});

/** Call-Key: exakt 32 Byte, base64url (Zod-Refine prüft die dekodierte Länge). */
const callKeyValueSchema = base64UrlSchema.refine(
  (value) => isValidCallKeyValue(value),
  'call_key muss 32 Byte base64url sein',
);

/** Zod-Schema des entschlüsselten Nutzlast-JSON, Diskriminator `type`. */
export const incomingPayloadSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('text'),
    body: z.string(),
    /** PROTOCOL §11-Name `replyTo` wird als Alias akzeptiert. */
    replyToMessageId: z.string().nullable().optional(),
    replyTo: z.string().nullable().optional(),
    ...clientFields,
  }),
  z.object({
    type: z.literal('file'),
    caption: z.string().nullable().optional(),
    attachments: z.array(fileReferenceSchema),
    ...clientFields,
  }),
  z.object({
    type: z.literal('reaction'),
    targetMessageId: z.string(),
    emoji: z.string(),
    action: z.enum(['add', 'remove']),
    ...clientFields,
  }),
  z.object({
    type: z.literal('edit'),
    targetMessageId: z.string(),
    body: z.string(),
    ...clientFields,
  }),
  z.object({
    type: z.literal('delete'),
    targetMessageId: z.string(),
    ...clientFields,
  }),
  z.object({
    type: z.literal('key_distribution'),
    groupId: z.string().min(1),
    epoch: z.number().int().min(0),
    distribution: senderKeyDistributionSchema,
    ...clientFields,
  }),
  z.object({
    type: z.literal('call_key'),
    key: callKeyValueSchema,
    epoch: z.number().int().min(0),
    ownerUserId: uuidSchema,
    expiresAt: z.number().int(),
    rotation: z.number().int().min(0).max(MAX_CALL_KEY_ROTATION),
    ...clientFields,
  }),
]);
export type IncomingPayload = z.infer<typeof incomingPayloadSchema>;

/**
 * Cache-Eintrag pro `messageId` (`plaintext/<id>`, verschlüsselt im
 * NexusKeyStore). Macht bereits entschlüsselte Nachrichten nach Reload/Re-Login
 * erneut anzeigbar, ohne den Ratchet-State erneut zu belasten.
 */
const plaintextCacheEntrySchema = z.object({
  /** Bindung an Konversation + Sender: verhindert, dass ein untergeschobener
   *  Server eine gecachte `messageId` in einen fremden Kontext umhängt. */
  conversationId: z.string(),
  senderDeviceId: z.string(),
  payload: incomingPayloadSchema,
  decryptedAt: z.number().int(),
});
type PlaintextCacheEntry = z.infer<typeof plaintextCacheEntrySchema>;

// ────────────────────────────────────────────────────────────────────────
// NexusE2EE
// ────────────────────────────────────────────────────────────────────────

/**
 * E2EE-Orchestrierung über ApiClient + NexusKeyStore.
 *
 * Die Chat-UI kennt weder Double Ratchet noch Sender Keys noch X3DH:
 * sie übergibt Klartext-Payloads und bekommt fertige `SendMessageRequest`s
 * bzw. `DecryptedEvent`s zurück. `decryptMessage` wirft nie.
 */
export class NexusE2EE {
  readonly #api: ApiClient;
  readonly #store: NexusKeyStore;
  readonly #backend: KeyValueStore;
  readonly #plaintextCacheLimit: number;
  #identity: IdentityKeyPair | null = null;
  /** In-Memory-Index des Plaintext-Caches: messageId → decryptedAt (lazy geladen). */
  #plaintextIndex: Map<string, number> | null = null;
  /** Empfangene/erzeugte SFrame-Call-Keys: `${conversationId}|${epoch}|${ownerUserId}`. */
  #callKeys = new Map<string, StoredCallKey>();
  #locked = false;

  private constructor(
    api: ApiClient,
    store: NexusKeyStore,
    backend: KeyValueStore,
    plaintextCacheLimit: number,
  ) {
    this.#api = api;
    this.#store = store;
    this.#backend = backend;
    this.#plaintextCacheLimit = Math.max(0, Math.trunc(plaintextCacheLimit));
  }

  static async create(options: NexusE2EEOptions): Promise<NexusE2EE> {
    const store = await NexusKeyStore.create({
      backend: options.backend,
      masterKey: options.masterKey,
    });
    const instance = new NexusE2EE(
      options.api,
      store,
      options.backend,
      options.plaintextCacheLimit ?? DEFAULT_PLAINTEXT_CACHE_LIMIT,
    );
    instance.#identity = await store.loadIdentity();
    return instance;
  }

  /**
   * Fingerprint der bereits geladenen E2EE-Identität (gleiche Berechnung wie
   * `bootstrap()`), **ohne** Prekeys hochzuladen. Der Web-Client kann damit
   * einen Identitätswechsel erkennen, bevor `bootstrap()` Keys unter der alten
   * `deviceId` hochlädt. Ohne geladene Identität: `null` (kein Throw) — der
   * Aufrufer entscheidet, ob er bootstrappen darf.
   */
  get identityFingerprint(): string | null {
    return this.#identity ? fingerprint(this.#identity.signingPublicKey) : null;
  }

  /**
   * Sperrt das Gerät (z. B. beim Logout): verwirft Identität und In-Memory-Caches,
   * schließt das Store-Backend (falls es `close()` anbietet). Der verschlüsselte
   * Store bleibt unangetastet. Weitere `decryptMessage`/`encryptForConversation`
   * werfen `E2EEError('not_bootstrapped')`.
   */
  lock(): void {
    if (this.#locked) return;
    this.#locked = true;
    this.#identity = null;
    this.#plaintextIndex = null;
    this.#callKeys.clear();
    const backend = this.#backend as KeyValueStore & { close?: () => void };
    if (typeof backend.close === 'function') backend.close();
  }

  get isLocked(): boolean {
    return this.#locked;
  }

  // ── Bootstrap ──────────────────────────────────────────────────────────

  /**
   * Identität laden/erzeugen, Signed Prekey (id 1) + 100 OPKs anlegen (falls
   * nicht vorhanden), `registrationId` in `meta/registrationId`, Keys hochladen
   * und nachfüllen, wenn `availableOneTimePrekeys < 20`.
   */
  async bootstrap(): Promise<{ identityFingerprint: string; oneTimePrekeysAvailable: number }> {
    this.#ensureUnlocked();
    this.#requireDeviceId(); // Gerät muss angemeldet sein (Device-ID kommt server-seitig aus der Session).

    // Identität
    let identity = await this.#store.loadIdentity();
    if (!identity) {
      identity = createIdentity();
      await this.#store.saveIdentity(identity);
    }
    this.#identity = identity;

    // registrationId (31-Bit, zufällig, persistent)
    let registrationId = await this.#store.readMeta<number>(REGISTRATION_ID_META);
    if (
      typeof registrationId !== 'number' ||
      !Number.isInteger(registrationId) ||
      registrationId < 0
    ) {
      registrationId = Math.floor(Math.random() * REGISTRATION_ID_MAX);
      await this.#store.writeMeta(REGISTRATION_ID_META, registrationId);
    }

    // Prekeys
    let prekeys = await this.#store.loadPrekeys();
    if (!prekeys) {
      prekeys = {
        signedPrekey: generateSignedPrekey(identity, SIGNED_PREKEY_ID),
        oneTimePrekeys: generateOneTimePrekeys(1, INITIAL_ONE_TIME_PREKEYS),
      };
      await this.#store.savePrekeys(prekeys);
    }
    const signedPrekey = prekeys.signedPrekey;
    let oneTimePrekeys = prekeys.oneTimePrekeys;

    // Upload
    const first = await this.#api.uploadDeviceKeys(
      deviceKeyUploadToApi({ identity, signedPrekey, oneTimePrekeys, registrationId }),
    );

    let available = first.availableOneTimePrekeys;
    if (available < ONE_TIME_PREKEY_REFILL_THRESHOLD) {
      const nextId = highestOneTimePrekeyId(oneTimePrekeys) + 1;
      const additions = generateOneTimePrekeys(nextId, ONE_TIME_PREKEY_REFILL_COUNT);
      oneTimePrekeys = [...oneTimePrekeys, ...additions];
      await this.#store.savePrekeys({ signedPrekey, oneTimePrekeys });
      const second = await this.#api.uploadDeviceKeys(
        deviceKeyUploadToApi({ identity, signedPrekey, oneTimePrekeys, registrationId }),
      );
      available = second.availableOneTimePrekeys;
    }

    return {
      identityFingerprint: fingerprint(identity.signingPublicKey),
      oneTimePrekeysAvailable: available,
    };
  }

  // ── Verschlüsseln ────────────────────────────────────────────────────

  async encryptForConversation(
    input: EncryptForConversationInput,
  ): Promise<EncryptForConversationResult> {
    this.#ensureUnlocked();
    const identity = this.#requireIdentity();
    const myDeviceId = this.#requireDeviceId();
    const conversation: ConversationRef = input.conversation;
    const payload = input.payload;
    const kind = messageKindFor(payload);
    const clientId = randomUUID();

    // Zielgeräte: alles mit Keys; hasKeys===false wird übersprungen; own:true ist Sync-Kopie.
    const targets = input.devices.filter((device) => device.hasKeys);
    if (targets.length === 0) {
      throw new E2EEError('no_keys', 'Kein Zielgerät mit hochgeladenen Schlüsseln.');
    }
    // Eigenes Gerät ebenfalls bedienen (Sync-Kopie); Session-Schlüssel kollidiert
    // nicht mit einer eingehenden Selbst-Session (siehe sessionKeyFor).

    const innerPlaintext = utf8Encode(JSON.stringify(innerPayloadFor(payload, clientId)));

    if (conversation.kind === 'group') {
      return this.#encryptGroup({
        conversation,
        targets,
        myDeviceId,
        kind,
        payload,
        clientId,
        innerPlaintext,
      });
    }

    const envelopes = await this.#encryptForDevices(targets, innerPlaintext, identity, myDeviceId);
    const request: SendMessageRequest = { clientId, kind, envelopes };
    applyRequestMetadata(request, payload);
    return { requests: [request], local: { clientId, kind, payload } };
  }

  // ── SFrame-Call-Keys ───────────────────────────────────────────────────

  /**
   * Erzeugt einen SFrame-Call-Key (32 B) für die aktuelle Konversations-Epoche
   * und verschlüsselt ihn als `control`-Nachricht an alle Zielgeräte.
   * **Speichert ihn nicht** — erst `commitCallKey` nach erfolgreichem Senden.
   */
  async encryptCallKey(input: {
    conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>;
    devices: ConversationDevice[];
    ownerUserId: string;
    ttlMs?: number;
    rotation?: number;
  }): Promise<{
    callKey: CallKey;
    requests: SendMessageRequest[];
    local: { clientId: string; kind: MessageKind; payload: OutgoingPayload };
  }> {
    this.#ensureUnlocked();
    if (!isUuid(input.ownerUserId)) {
      throw new Error('ownerUserId muss eine UUID sein.');
    }
    const rotation = input.rotation ?? 0;
    this.#assertRotationCap(rotation);

    const ttl = clampCallKeyTtl(input.ttlMs ?? DEFAULT_CALL_KEY_TTL_MS);
    const callKey: CallKey = {
      key: bytesToBase64Url(randomBytes(CALL_KEY_BYTES)),
      epoch: input.conversation.keyEpoch,
      ownerUserId: input.ownerUserId,
      expiresAt: Date.now() + ttl,
      rotation,
    };

    const result = await this.encryptForConversation({
      conversation: input.conversation,
      devices: input.devices,
      payload: { type: 'call_key', ...callKey },
    });

    // Kein Commit hier: erst nach erfolgreichem Senden aller Requests.
    return { callKey, requests: result.requests, local: result.local };
  }

  /**
   * Übernimmt einen zuvor mit `encryptCallKey` erzeugten Key lokal — erst
   * **nach** erfolgreichem Senden der Requests aufrufen. Validiert Key/Epoche/
   * Owner/TTL; ungültige Werte werfen.
   */
  commitCallKey(conversationId: string, callKey: CallKey): void {
    if (conversationId.trim().length === 0) throw new Error('conversationId fehlt.');
    if (!isValidCallKeyValue(callKey.key)) {
      throw new Error('call_key muss 32 Byte base64url sein.');
    }
    if (!Number.isInteger(callKey.epoch) || callKey.epoch < 0) {
      throw new Error('call_key epoch ist ungültig.');
    }
    this.#assertRotationCap(callKey.rotation);
    if (!isUuid(callKey.ownerUserId)) {
      throw new Error('ownerUserId muss eine UUID sein.');
    }
    if (
      !Number.isFinite(callKey.expiresAt) ||
      callKey.expiresAt > Date.now() + MAX_CALL_KEY_TTL_MS
    ) {
      throw new Error('call_key expiresAt liegt zu weit in der Zukunft.');
    }
    this.#rememberCallKey(conversationId, callKey);
  }

  /**
   * Re-Broadcast eines **bestehenden** Call-Keys (Owner-Re-Broadcast): verschlüsselt
   * denselben Key erneut als `control`-Nachricht an die aktuellen Geräte, damit
   * ein neu hinzugekommener Teilnehmer ihn adoptieren kann. Erzeugt keinen neuen
   * Key und ändert den lokalen Store nicht (der Owner hat ihn bereits).
   */
  async broadcastCallKey(input: {
    conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>;
    devices: ConversationDevice[];
    callKey: CallKey;
    ownerUserId: string;
  }): Promise<{ requests: SendMessageRequest[] }> {
    this.#ensureUnlocked();

    if (!isUuid(input.ownerUserId)) {
      throw new Error('ownerUserId muss eine UUID sein.');
    }
    if (input.callKey.ownerUserId !== input.ownerUserId) {
      throw new Error('callKey.ownerUserId gehört nicht zu diesem Nutzer.');
    }
    if (input.callKey.epoch !== input.conversation.keyEpoch) {
      throw new Error('callKey.epoch passt nicht zur aktuellen Konversations-Epoche.');
    }
    if (!isValidCallKeyValue(input.callKey.key)) {
      throw new Error('call_key muss 32 Byte base64url sein.');
    }
    this.#assertRotationCap(input.callKey.rotation);
    const now = Date.now();
    if (input.callKey.expiresAt <= now) {
      throw new Error('callKey ist abgelaufen.');
    }
    if (input.callKey.expiresAt > now + MAX_CALL_KEY_TTL_MS) {
      throw new Error('callKey expiresAt liegt zu weit in der Zukunft.');
    }

    const result = await this.encryptForConversation({
      conversation: input.conversation,
      devices: input.devices,
      payload: { type: 'call_key', ...input.callKey },
    });

    // Kein Store-Change: der Owner hält den Key bereits.
    return { requests: result.requests };
  }

  /**
   * Entfernt alle Call-Keys einer Konversation (Call-Start/Ende) — inklusive der
   * `call_key`-Einträge im (verschlüsselten) Plaintext-Cache, damit ein Key nicht
   * nach Reload aus dem Cache rematerialisiert.
   */
  async clearCallKeys(conversationId: string): Promise<void> {
    for (const [id, entry] of this.#callKeys) {
      if (entry.conversationId === conversationId) this.#callKeys.delete(id);
    }
    // Nach lock() ist das Store-Backend geschlossen; RAM-Cache ist bereits leer.
    if (!this.#locked) await this.#eraseCachedCallKeys(conversationId);
  }

  async #eraseCachedCallKeys(conversationId: string): Promise<void> {
    const keys = await this.#store.listEntryKeys(PLAINTEXT_CACHE_PREFIX);
    for (const key of keys) {
      const messageId = key.slice(PLAINTEXT_CACHE_PREFIX.length);
      const entry = await this.#readCacheRaw(messageId);
      if (entry && entry.conversationId === conversationId && entry.payload.type === 'call_key') {
        await this.#store.deleteEntry(key);
        this.#plaintextIndex?.delete(messageId);
      }
    }
  }

  /**
   * Gültiger Call-Key für Konversation+Epoche: **höchste `rotation`** gewinnt,
   * bei Gleichstand deterministisch der **lexikografisch niedrigste**
   * `ownerUserId`.
   */
  getCallKey(
    conversationId: string,
    epoch: number,
  ): { key: string; ownerUserId: string; expiresAt: number; rotation: number } | null {
    const now = Date.now();
    this.#pruneCallKeys(now);

    const candidates = [...this.#callKeys.values()].filter(
      (entry) =>
        entry.conversationId === conversationId && entry.epoch === epoch && entry.expiresAt > now,
    );
    if (candidates.length === 0) return null;

    // Höchste Rotation gewinnt; Tie → lexikografisch niedrigster Owner.
    candidates.sort((a, b) => {
      if (a.rotation !== b.rotation) return b.rotation - a.rotation;
      return a.ownerUserId < b.ownerUserId ? -1 : a.ownerUserId > b.ownerUserId ? 1 : 0;
    });
    const chosen = candidates[0]!;
    return {
      key: chosen.key,
      ownerUserId: chosen.ownerUserId,
      expiresAt: chosen.expiresAt,
      rotation: chosen.rotation,
    };
  }

  #rememberCallKey(conversationId: string, callKey: CallKey): void {
    this.#pruneCallKeys();

    const id = `${conversationId}|${callKey.epoch}|${callKey.ownerUserId}`;
    const existing = this.#callKeys.get(id);
    // Pro Owner: höhere Rotation gewinnt; nur bei Gleichstand entscheidet das
    // spätere expiresAt. Eine niedrigere Rotation wird nie übernommen.
    const wins =
      !existing ||
      callKey.rotation > existing.rotation ||
      (callKey.rotation === existing.rotation && callKey.expiresAt >= existing.expiresAt);
    if (wins) {
      this.#callKeys.set(id, { conversationId, ...callKey });
    }

    // Wachstum begrenzen: max. 32 Owner pro (Konversation, Epoche). Verworfen
    // werden zuerst die niedrigsten Rotationen (dann frühestes expiresAt), damit
    // keine höhere Rotation verloren geht.
    const sameEpoch = [...this.#callKeys.entries()].filter(
      ([, entry]) => entry.conversationId === conversationId && entry.epoch === callKey.epoch,
    );
    if (sameEpoch.length > MAX_CALL_KEYS_PER_EPOCH) {
      sameEpoch.sort((a, b) => {
        if (a[1].rotation !== b[1].rotation) return a[1].rotation - b[1].rotation;
        return a[1].expiresAt - b[1].expiresAt;
      });
      const excess = sameEpoch.length - MAX_CALL_KEYS_PER_EPOCH;
      for (let index = 0; index < excess; index += 1) {
        const entry = sameEpoch[index];
        if (entry) this.#callKeys.delete(entry[0]);
      }
    }
  }

  /**
   * Rotation muss eine sichere Ganzzahl im absoluten Cap sein. Eingehend wird
   * jede Rotation bis zum Cap akzeptiert (neue Geräte ohne Historie adoptieren
   * einen Owner-Broadcast mit beliebiger Rotation); das Cap verhindert
   * Übergrößen.
   */
  #assertRotationCap(rotation: number): void {
    if (!Number.isSafeInteger(rotation) || rotation < 0 || rotation > MAX_CALL_KEY_ROTATION) {
      throw new Error(
        `call_key rotation muss eine ganze Zahl zwischen 0 und ${MAX_CALL_KEY_ROTATION} sein.`,
      );
    }
  }

  #pruneCallKeys(now = Date.now()): void {
    for (const [id, entry] of this.#callKeys) {
      if (entry.expiresAt <= now) this.#callKeys.delete(id);
    }
  }

  async #encryptForDevices(
    targets: ConversationDevice[],
    innerPlaintext: Uint8Array,
    identity: IdentityKeyPair,
    myDeviceId: string,
  ): Promise<SendMessageRequest['envelopes']> {
    const envelopes: SendMessageRequest['envelopes'] = [];
    for (const device of targets) {
      const sessionKey = sessionKeyFor(device.deviceId, myDeviceId);
      const session = await this.#sessionForDevice(device, identity, myDeviceId);
      const prekeyMessage = session.pendingInitialMessage;
      const encrypted = session.session.encrypt(innerPlaintext);
      await this.#persistSession(sessionKey, {
        ratchet: session.session.toState(),
        pendingInitialMessage: null, // nur die erste Nachricht trägt sie
        peerIdentitySigningPublicKey: session.peerIdentitySigningPublicKey,
      });
      envelopes.push({
        recipientDeviceId: device.deviceId,
        header: serializeHeader(encrypted.header),
        ciphertext: bytesToBase64Url(encrypted.ciphertext),
        prekeyMessage,
      });
    }
    return envelopes;
  }

  async #encryptGroup(args: {
    conversation: ConversationRef;
    targets: ConversationDevice[];
    myDeviceId: string;
    kind: MessageKind;
    payload: OutgoingPayload;
    clientId: string;
    innerPlaintext: Uint8Array;
  }): Promise<EncryptForConversationResult> {
    const { conversation, targets, myDeviceId, kind, payload, clientId, innerPlaintext } = args;
    const identity = this.#requireIdentity();
    const groupId = `${conversation.id}|${myDeviceId}`;
    const epoch = conversation.keyEpoch;

    const requests: SendMessageRequest[] = [];

    // Sender-Key-State (senderkey/<groupId>/<epoch>); groupId = conv|senderDevice für Sender & Empfänger.
    const stored = await this.#store.loadSenderKey(groupId, epoch);
    let senderKey: SenderKeyState;
    if (stored) {
      senderKey = SenderKeyState.fromState(stored);
    } else {
      senderKey = SenderKeyState.create({ groupId, epoch });
      await this.#store.saveSenderKey(groupId, epoch, senderKey.toState());

      // Own-Receiver-Copy für die eigene Entschlüsselung (Selbst-Kopie).
      await this.#store.saveSenderKey(
        `${groupId}${OWN_RECEIVER_SUFFIX}`,
        epoch,
        ownReceiverSnapshot(senderKey.toState()),
      );

      // Erster Request: Key-Distribution geräteweise an ALLE Zielgeräte (kind: control).
      const distributionPayload = utf8Encode(
        JSON.stringify({
          type: 'key_distribution',
          groupId,
          epoch,
          distribution: {
            chainKey: bytesToBase64Url(senderKey.toDistribution().chainKey),
            signingPublicKey: bytesToBase64Url(senderKey.toDistribution().signingPublicKey),
          },
          clientId: randomUUID(),
          sentAt: Date.now(),
        }),
      );
      const distributionEnvelopes = await this.#encryptForDevices(
        targets,
        distributionPayload,
        identity,
        myDeviceId,
      );
      requests.push({ clientId: randomUUID(), kind: 'control', envelopes: distributionEnvelopes });
    }

    // Zweiter Request: Inhalt als gemeinsamer Sender-Key-Ciphertext.
    const message = senderKey.encrypt(innerPlaintext);
    await this.#store.saveSenderKey(groupId, epoch, senderKey.toState());
    const groupPayload = bytesToBase64Url(
      utf8Encode(JSON.stringify(senderKeyMessageToJson(message))),
    );
    const contentRequest: SendMessageRequest = {
      clientId,
      kind,
      envelopes: [],
      groupEnvelope: { epoch, payload: groupPayload },
    };
    applyRequestMetadata(contentRequest, payload);
    requests.push(contentRequest);

    return { requests, local: { clientId, kind, payload } };
  }

  // ── Entschlüsseln ────────────────────────────────────────────────────

  /**
   * Wirft nur nach `lock()` (`not_bootstrapped`); sonst immer ein
   * `DecryptedEvent` (ggf. `undecryptable` mit prägnantem Grund).
   */
  async decryptMessage(input: {
    message: ChatMessage;
    conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>;
  }): Promise<DecryptedEvent> {
    this.#ensureUnlocked();
    const message = input.message;
    try {
      // Plaintext-Cache zuerst: nach Reload/Re-Login ist der Ratchet-State
      // weiter fortgeschritten; bereits entschlüsselte Nachrichten kommen aus
      // dem Cache statt als `replay` zu scheitern.
      const cached = await this.#readCacheForMessage(message);
      if (cached) return this.#eventFromCachedPayload(message, cached.payload);

      const envelope = message.envelope;
      if (!envelope) return undecryptable(message, 'Kein Envelope für dieses Gerät.');

      // Gruppen-Payload (Sender Keys)
      if (envelope.groupPayload !== null) {
        return await this.#decryptGroup(
          message,
          envelope.groupPayload,
          envelope.epoch,
          input.conversation,
        );
      }

      // Geräteweises Envelope (Double Ratchet)
      if (envelope.header !== null && envelope.ciphertext !== null) {
        const { plaintext, consumedPrekeys } = await this.#decryptDeviceWise(
          message,
          envelope.header,
          envelope.ciphertext,
          envelope.prekeyMessage ?? null,
        );
        // Cache-Write passiert in #eventFromPayload — VOR dem OPK-Verbrauch.
        const event = await this.#eventFromPayload(message, plaintext);
        if (consumedPrekeys) {
          // Teilfehler beim OPK-Aufräumen darf die (bereits gecachte) Nachricht
          // nicht unlesbar machen; die OPK bleibt dann ggf. erhalten.
          try {
            await this.#store.savePrekeys(consumedPrekeys);
          } catch {
            // bewusst ignoriert — Klartext ist gecacht, Retry liefert ihn aus dem Cache.
          }
        }
        return event;
      }

      return undecryptable(message, 'Envelope ohne Ciphertext (nichts für dieses Gerät).');
    } catch (error) {
      if (error instanceof CryptoError && error.code === 'replay') {
        return undecryptable(message, 'bereits verarbeitet oder abgelaufen');
      }
      return undecryptable(message, errorReason(error));
    }
  }

  async #decryptDeviceWise(
    message: ChatMessage,
    header: string,
    ciphertext: string,
    prekeyMessage: string | null,
  ): Promise<{
    plaintext: Uint8Array;
    consumedPrekeys: { signedPrekey: SignedPrekeyPair; oneTimePrekeys: OneTimePrekeyPair[] } | null;
  }> {
    const identity = this.#requireIdentity();
    const peerDeviceId = message.senderDeviceId;

    let session: DoubleRatchetSession;
    let peerIdentitySigningPublicKey: string;
    let pendingInitialMessage: string | null = null;
    // OPK erst nach erfolgreichem decrypt + persistSession verbrennen.
    let opkToConsume: {
      signedPrekey: SignedPrekeyPair;
      oneTimePrekeys: OneTimePrekeyPair[];
    } | null = null;

    const existing = await this.#loadSession(peerDeviceId);
    if (existing) {
      session = DoubleRatchetSession.fromState(existing.ratchet);
      peerIdentitySigningPublicKey = existing.peerIdentitySigningPublicKey;
      pendingInitialMessage = existing.pendingInitialMessage;
    } else {
      if (prekeyMessage === null) {
        throw new E2EEError('undecryptable', 'Keine Session und keine prekeyMessage.');
      }
      const initialMessage = deserializeInitialMessage(prekeyMessage);

      const prekeys = await this.#store.loadPrekeys();
      if (!prekeys) throw new E2EEError('no_keys', 'Keine lokalen Prekeys.');

      const signedPrekey: SignedPrekeyPair | null =
        prekeys.signedPrekey.id === initialMessage.signedPrekeyId ? prekeys.signedPrekey : null;
      if (!signedPrekey) throw new E2EEError('no_keys', 'Signed-Prekey unbekannt oder rotiert.');

      let oneTimePrekey: OneTimePrekeyPair | null = null;
      if (initialMessage.oneTimePrekeyId !== null) {
        oneTimePrekey =
          prekeys.oneTimePrekeys.find((p) => p.id === initialMessage.oneTimePrekeyId) ?? null;
        if (!oneTimePrekey)
          throw new E2EEError('no_keys', 'One-Time-Prekey unbekannt oder bereits verbraucht.');
      }

      const inbound = createInboundSession({
        identity,
        signedPrekey,
        oneTimePrekey,
        initialMessage,
      });
      session = inbound.session;
      peerIdentitySigningPublicKey = bytesToBase64Url(initialMessage.identitySigningPublicKey);

      if (oneTimePrekey) {
        opkToConsume = {
          signedPrekey: prekeys.signedPrekey,
          oneTimePrekeys: prekeys.oneTimePrekeys.filter((p) => p.id !== oneTimePrekey!.id),
        };
      }
    }

    // Erst entschlüsseln (authentifiziert) — schlägt das fehl, bleibt die OPK
    // erhalten und die Session wird nicht persistiert (kein DoS durch Fälschung).
    const plaintext = session.decrypt(deserializeHeader(header), base64UrlToBytes(ciphertext));

    await this.#persistSession(peerDeviceId, {
      ratchet: session.toState(),
      pendingInitialMessage,
      peerIdentitySigningPublicKey,
    });

    // OPK-Verbrauch wird vom Aufrufer NACH dem Cache-Write ausgeführt, damit ein
    // Teilfehler die Nachricht nicht unlesbar macht.
    return { plaintext, consumedPrekeys: opkToConsume };
  }

  async #decryptGroup(
    message: ChatMessage,
    groupPayload: string,
    envelopeEpoch: number | null,
    conversation: Pick<ConversationSummary, 'id' | 'kind' | 'keyEpoch'>,
  ): Promise<DecryptedEvent> {
    // Epoche durchsetzen: Nachrichten alter/neuer Epochen nicht stillschweigend
    // mit einem passenden Sender-Key entschlüsseln.
    if (envelopeEpoch !== null && envelopeEpoch !== conversation.keyEpoch) {
      return undecryptable(message, 'Epoche veraltet');
    }

    const senderKeyMessage = senderKeyMessageFromJson(
      JSON.parse(utf8Decode(base64UrlToBytes(groupPayload))),
    );
    // Auch die innere Sender-Key-Epoche muss zur Konversation passen (nicht nur
    // `envelope.epoch`): sonst könnte ein aktuelles Mitglied eine alte
    // Sender-Key-Nachricht einbetten.
    if (senderKeyMessage.epoch !== conversation.keyEpoch) {
      return undecryptable(message, 'Epoche veraltet');
    }
    const groupId = senderKeyMessage.groupId;
    const epoch = senderKeyMessage.epoch;

    const myDeviceId = this.#api.currentDeviceId;
    const own = myDeviceId !== null && message.senderDeviceId === myDeviceId;
    const slotGroupId = own ? `${groupId}${OWN_RECEIVER_SUFFIX}` : groupId;

    const stored = await this.#store.loadSenderKey(slotGroupId, epoch);
    if (!stored) return undecryptable(message, 'Sender-Key unbekannt');

    const senderKey = SenderKeyState.fromState(stored);
    const plaintext = senderKey.decrypt(senderKeyMessage);
    await this.#store.saveSenderKey(slotGroupId, epoch, senderKey.toState());

    return this.#eventFromPayload(message, plaintext);
  }

  async #eventFromPayload(message: ChatMessage, plaintext: Uint8Array): Promise<DecryptedEvent> {
    let json: unknown;
    try {
      json = JSON.parse(utf8Decode(plaintext));
    } catch {
      throw new Error('Entschlüsselter Inhalt ist kein JSON.');
    }
    const parsed = incomingPayloadSchema.safeParse(json);
    if (!parsed.success) throw new Error('Entschlüsselter Payload hat unerwartete Struktur.');
    const payload = parsed.data;

    // key_distribution ist an Konversation + Sender-Gerät gebunden (Anti-Spoofing).
    if (payload.type === 'key_distribution') {
      const expectedGroupId = `${message.conversationId}|${message.senderDeviceId}`;
      if (payload.groupId !== expectedGroupId) {
        throw new Error('Key-Distribution gehört zu einer anderen Gruppe/Gerät.');
      }
      await this.#storeKeyDistribution(payload);
    }

    // Erfolgreich entschlüsselt → verschlüsselt cachen (idempotent pro messageId).
    await this.#writeCacheEntry(message, payload);

    return this.#eventForPayload(message, payload);
  }

  /** Wendet eine Key-Distribution an, ohne einen vorhandenen Sender-Key zu überschreiben. */
  async #storeKeyDistribution(
    payload: IncomingPayload & { type: 'key_distribution' },
  ): Promise<void> {
    // Ein vorhandener Sender-Key mit Signatur-Secret (eigener Sender-Key) darf
    // niemals durch eine Distribution überschrieben werden (DoS-Schutz).
    const existing = await this.#store.loadSenderKey(payload.groupId, payload.epoch);
    if (existing && existing.signingSecretKey !== null) return;

    const senderKey = SenderKeyState.fromDistribution({
      groupId: payload.groupId,
      epoch: payload.epoch,
      chainKey: base64UrlToBytes(payload.distribution.chainKey),
      signingPublicKey: base64UrlToBytes(payload.distribution.signingPublicKey),
    });
    await this.#store.saveSenderKey(payload.groupId, payload.epoch, senderKey.toState());
  }

  /** Baut das Event aus einem bereits geparsten (ggf. gecachten) Payload (ohne Seiteneffekte). */
  #eventForPayload(message: ChatMessage, payload: IncomingPayload): DecryptedEvent {
    switch (payload.type) {
      case 'text':
        return {
          type: 'text',
          message,
          body: payload.body,
          replyToMessageId: payload.replyToMessageId ?? payload.replyTo ?? null,
          clientId: payload.clientId ?? null,
        };
      case 'file':
        return {
          type: 'file',
          message,
          caption: payload.caption ?? null,
          attachments: payload.attachments,
          clientId: payload.clientId ?? null,
        };
      case 'reaction':
        return {
          type: 'reaction',
          message,
          targetMessageId: payload.targetMessageId,
          emoji: payload.emoji,
          action: payload.action,
        };
      case 'edit':
        return {
          type: 'edit',
          message,
          targetMessageId: payload.targetMessageId,
          body: payload.body,
        };
      case 'delete':
        return { type: 'delete', message, targetMessageId: payload.targetMessageId };
      case 'key_distribution':
        return {
          type: 'key_distribution',
          message,
          groupId: payload.groupId,
          epoch: payload.epoch,
        };
      case 'call_key': {
        // Fail closed: nur als control-Nachricht, Owner muss der echte Sender sein.
        if (message.kind !== 'control') {
          throw new Error('call_key ist nur als control-Nachricht erlaubt.');
        }
        if (payload.ownerUserId !== message.senderUserId) {
          throw new Error('call_key ownerUserId passt nicht zum Sender.');
        }
        if (payload.expiresAt > Date.now() + MAX_CALL_KEY_TTL_MS) {
          throw new Error('call_key expiresAt liegt zu weit in der Zukunft.');
        }
        // Eingehend: jede Rotation über knownMax bis zum Cap akzeptieren — neue
        // Geräte ohne Historie müssen einen Owner-Broadcast (z. B. Rotation 5)
        // adoptieren können.
        this.#assertRotationCap(payload.rotation);
        const callKey: CallKey = {
          key: payload.key,
          epoch: payload.epoch,
          ownerUserId: payload.ownerUserId,
          expiresAt: payload.expiresAt,
          rotation: payload.rotation,
        };
        this.#rememberCallKey(message.conversationId, callKey);
        return { type: 'call_key', message, ...callKey };
      }
    }
  }

  // ── Dateien ──────────────────────────────────────────────────────────

  /** Verschlüsseln + Upload (presigned PUTs); FileReference für die E2EE-Payload. */
  async encryptAndUploadFile(input: {
    bytes: Uint8Array;
    name: string;
    mime: string;
    chunkSize?: number;
  }): Promise<FileReference> {
    const attachmentId = randomUUID();
    const chunkSize = input.chunkSize ?? DEFAULT_CHUNK_SIZE;
    const { chunks, fileKey } = await encryptFileBytes(input.bytes, { attachmentId, chunkSize });

    const totalBytes = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const ciphertextSha256 = bytesToBase64Url(sha256Hash(concatBytes(...chunks)));

    const init = await this.#api.initAttachment({
      attachmentId,
      chunkSize,
      chunkCount: chunks.length,
      totalBytes,
      ciphertextSha256,
    });

    // Presigned PUTs (nur Ciphertext); 2xx erwartet.
    for (const upload of init.uploads) {
      const chunk = chunks[upload.index];
      if (!chunk) throw new E2EEError('undecryptable', `Chunk ${upload.index} fehlt.`);
      const response = await fetch(upload.url, { method: 'PUT', body: toBody(chunk) });
      if (!response.ok) {
        throw new E2EEError('undecryptable', `Upload fehlgeschlagen (HTTP ${response.status}).`);
      }
    }

    await this.#api.completeAttachment(attachmentId);

    return {
      attachmentId,
      fileKey: encodeFileKey(fileKey),
      name: input.name,
      mime: input.mime,
      size: input.bytes.length,
      chunkCount: chunks.length,
    };
  }

  /** Download + Entschlüsseln. */
  async downloadFile(reference: FileReference): Promise<Uint8Array> {
    const { downloads } = await this.#api.attachmentUrls(reference.attachmentId);
    const chunks: Uint8Array[] = new Array(reference.chunkCount).fill(new Uint8Array(0));
    for (const download of downloads) {
      const response = await fetch(download.url);
      if (!response.ok)
        throw new E2EEError('undecryptable', `Download fehlgeschlagen (HTTP ${response.status}).`);
      chunks[download.index] = new Uint8Array(await response.arrayBuffer());
    }
    return decryptFileBytes(chunks, decodeFileKey(reference.fileKey), reference.attachmentId);
  }

  // ── Safety Numbers ─────────────────────────────────────────────────────

  safetyNumberFor(peerIdentitySigningPublicKey: string): string {
    const identity = this.#requireIdentity();
    return computeSafetyNumber(
      identity.signingPublicKey,
      base64UrlToBytes(peerIdentitySigningPublicKey),
    );
  }

  /**
   * Peer-Signing-Key aus dem gespeicherten Session-State (`session/<peerDeviceId>`).
   * `null`, solange keine Session existiert oder das Feld leer ist.
   */
  async peerIdentitySigningPublicKey(peerDeviceId: string): Promise<string | null> {
    const state = await this.#loadSession(peerDeviceId);
    if (!state) return null;
    const key = state.peerIdentitySigningPublicKey;
    return key.length > 0 ? key : null;
  }

  /**
   * Eigene Safety Number gegen das Peer-Gerät (aus dem Session-State).
   * `null`, wenn kein Peer-Signing-Key vorliegt (noch keine Session).
   */
  async safetyNumberForDevice(peerDeviceId: string): Promise<string | null> {
    const peerKey = await this.peerIdentitySigningPublicKey(peerDeviceId);
    if (!peerKey) return null;
    return this.safetyNumberFor(peerKey);
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #sessionForDevice(
    device: ConversationDevice,
    identity: IdentityKeyPair,
    myDeviceId: string,
  ): Promise<{
    session: DoubleRatchetSession;
    pendingInitialMessage: string | null;
    peerIdentitySigningPublicKey: string;
  }> {
    const peerDeviceId = device.deviceId;
    const sessionKey = sessionKeyFor(peerDeviceId, myDeviceId);

    const existing = await this.#loadSession(sessionKey);
    if (existing) {
      return {
        session: DoubleRatchetSession.fromState(existing.ratchet),
        pendingInitialMessage: existing.pendingInitialMessage,
        peerIdentitySigningPublicKey: existing.peerIdentitySigningPublicKey,
      };
    }

    // Keine Session: Prekey-Bundle claimen + X3DH (wie bei Signal).
    let bundle: PrekeyBundlePublic;
    try {
      const claimed = await this.#api.claimPrekeys({
        userId: device.userId,
        deviceIds: [peerDeviceId],
      });
      const first = claimed[0];
      if (!first)
        throw new E2EEError('missing_bundle', `Kein Prekey-Bundle für Gerät ${peerDeviceId}.`);
      bundle = prekeyBundleFromApi(first);
    } catch (error) {
      if (error instanceof E2EEError) throw error;
      throw new E2EEError('missing_bundle', `Prekey-Bundle nicht abrufbar: ${errorReason(error)}`);
    }

    let outbound;
    try {
      outbound = createOutboundSession({ identity, bundle });
    } catch (error) {
      throw new E2EEError('missing_bundle', `X3DH fehlgeschlagen: ${errorReason(error)}`);
    }

    const pendingInitialMessage = serializeInitialMessage(outbound.initialMessage);
    const peerIdentitySigningPublicKey = bytesToBase64Url(bundle.identitySigningPublicKey);

    await this.#persistSession(sessionKey, {
      ratchet: outbound.session.toState(),
      pendingInitialMessage,
      peerIdentitySigningPublicKey,
    });

    return { session: outbound.session, pendingInitialMessage, peerIdentitySigningPublicKey };
  }

  async #loadSession(peerDeviceId: string): Promise<SessionState | null> {
    const raw = await this.#store.loadSession(peerDeviceId);
    if (raw === null) return null;
    const parsed = sessionStateSchema.safeParse(raw);
    if (!parsed.success)
      throw new E2EEError('not_bootstrapped', 'Gespeicherter Session-State ist beschädigt.');
    return parsed.data;
  }

  async #persistSession(peerDeviceId: string, state: SessionState): Promise<void> {
    await this.#store.saveSession(peerDeviceId, state as unknown as RatchetState);
  }

  // ── Key-Backup (Geräte-Umzug) ──────────────────────────────────────────

  /**
   * Erzeugt ein passphrase-verschlüsseltes Backup der Verlaufs-relevanten
   * Einträge (`plaintext/`, `senderkey/`). Identität, Prekeys, Meta **und
   * Ratchet-Sessions** bleiben bewusst draußen: Sessions sind gerätegebunden,
   * Gerät B baut sie per X3DH/Prekey neu auf; 1:1-Verlauf kommt aus dem
   * Plaintext-Cache.
   */
  async exportBackup(passphrase: string): Promise<string> {
    this.#ensureUnlocked();
    const entries = await this.#store.exportEntries(KEY_BACKUP_PREFIXES);
    return sealKeyBackup({ entries, passphrase });
  }

  /**
   * Spielt ein Backup ein (Lücken füllen, kein Overwrite). Jeder Eintrag wird
   * vor dem Schreiben gegen die Whitelist geprüft — bei einem Verstoß wird
   * nichts importiert (fail closed).
   */
  async restoreBackup(backup: string, passphrase: string): Promise<KeyBackupRestoreResult> {
    this.#ensureUnlocked();
    const { entries } = await openKeyBackup(backup, passphrase);
    for (const key of Object.keys(entries)) {
      if (!KEY_BACKUP_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        throw new E2EEError(
          'invalid_message',
          `Key-Backup enthält einen unerlaubten Eintrag: ${key}`,
        );
      }
    }
    const result = await this.#store.importEntries(entries, { overwrite: false });
    // Neue Cache-Einträge müssen beim nächsten Zugriff aus dem Store kommen.
    this.#plaintextIndex = null;
    return result;
  }

  // ── Plaintext-Cache ────────────────────────────────────────────────────

  #eventFromCachedPayload(message: ChatMessage, payload: IncomingPayload): DecryptedEvent {
    return this.#eventForPayload(message, payload);
  }

  async #readCacheRaw(messageId: string): Promise<PlaintextCacheEntry | null> {
    try {
      const raw = await this.#store.readEntry<unknown>(`${PLAINTEXT_CACHE_PREFIX}${messageId}`);
      if (raw === null) return null;
      const parsed = plaintextCacheEntrySchema.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Cache-Treffer nur bei identischer Konversation + Sender; sonst verwerfen. */
  async #readCacheForMessage(message: ChatMessage): Promise<PlaintextCacheEntry | null> {
    const entry = await this.#readCacheRaw(message.id);
    if (!entry) return null;
    if (
      entry.conversationId !== message.conversationId ||
      entry.senderDeviceId !== message.senderDeviceId
    ) {
      await this.#store.deleteEntry(`${PLAINTEXT_CACHE_PREFIX}${message.id}`);
      this.#plaintextIndex?.delete(message.id);
      return null;
    }
    return entry;
  }

  async #writeCacheEntry(message: ChatMessage, payload: IncomingPayload): Promise<void> {
    const decryptedAt = Date.now();
    await this.#store.writeEntry(`${PLAINTEXT_CACHE_PREFIX}${message.id}`, {
      conversationId: message.conversationId,
      senderDeviceId: message.senderDeviceId,
      payload,
      decryptedAt,
    });
    const index = await this.#ensureCacheIndex();
    index.set(message.id, decryptedAt);
    await this.#pruneCache(index);
  }

  /** messageId → decryptedAt, beim ersten Zugriff aus dem Store rekonstruiert. */
  async #ensureCacheIndex(): Promise<Map<string, number>> {
    if (this.#plaintextIndex) return this.#plaintextIndex;
    const index = new Map<string, number>();
    const keys = await this.#store.listEntryKeys(PLAINTEXT_CACHE_PREFIX);
    for (const key of keys) {
      const messageId = key.slice(PLAINTEXT_CACHE_PREFIX.length);
      const entry = await this.#readCacheRaw(messageId);
      if (entry) index.set(messageId, entry.decryptedAt);
    }
    this.#plaintextIndex = index;
    return index;
  }

  /** Hält den Cache bei ≤ Limit; entfernt die ältesten `decryptedAt` zuerst. */
  async #pruneCache(index: Map<string, number>): Promise<void> {
    if (index.size <= this.#plaintextCacheLimit) return;
    const oldest = [...index.entries()].sort((a, b) => a[1] - b[1]);
    const excess = index.size - this.#plaintextCacheLimit;
    for (let i = 0; i < excess; i += 1) {
      const entry = oldest[i];
      if (!entry) break;
      const [messageId] = entry;
      index.delete(messageId);
      await this.#store.deleteEntry(`${PLAINTEXT_CACHE_PREFIX}${messageId}`);
    }
  }

  #ensureUnlocked(): void {
    if (this.#locked) {
      throw new E2EEError('not_bootstrapped', 'Gerät ist gesperrt — lock() wurde aufgerufen.');
    }
  }

  #requireIdentity(): IdentityKeyPair {
    if (!this.#identity)
      throw new E2EEError('not_bootstrapped', 'Keine Identität — bootstrap() zuerst aufrufen.');
    return this.#identity;
  }

  #requireDeviceId(): string {
    const deviceId = this.#api.currentDeviceId;
    if (!deviceId)
      throw new E2EEError('not_bootstrapped', 'Keine eigene Geräte-ID (nicht angemeldet).');
    return deviceId;
  }
}

// ────────────────────────────────────────────────────────────────────────
// Helfer
// ────────────────────────────────────────────────────────────────────────

function messageKindFor(payload: OutgoingPayload): MessageKind {
  switch (payload.type) {
    case 'text':
      return 'text';
    case 'file':
      return 'file';
    case 'reaction':
      return 'reaction';
    case 'edit':
    case 'delete':
    case 'call_key':
      return 'control';
  }
}

/** Inner-Payload (JSON im Ciphertext) inkl. clientId/sentAt. */
function innerPayloadFor(payload: OutgoingPayload, clientId: string): Record<string, unknown> {
  const sentAt = Date.now();
  switch (payload.type) {
    case 'text': {
      const inner: Record<string, unknown> = { type: 'text', body: payload.body, clientId, sentAt };
      if (payload.replyToMessageId !== undefined)
        inner['replyToMessageId'] = payload.replyToMessageId;
      return inner;
    }
    case 'file':
      return {
        type: 'file',
        caption: payload.caption ?? null,
        attachments: payload.attachments,
        clientId,
        sentAt,
      };
    case 'reaction':
      return {
        type: 'reaction',
        targetMessageId: payload.targetMessageId,
        emoji: payload.emoji,
        action: payload.action,
        clientId,
        sentAt,
      };
    case 'edit':
      return {
        type: 'edit',
        targetMessageId: payload.targetMessageId,
        body: payload.body,
        clientId,
        sentAt,
      };
    case 'delete':
      return { type: 'delete', targetMessageId: payload.targetMessageId, clientId, sentAt };
    case 'call_key':
      return {
        type: 'call_key',
        key: payload.key,
        epoch: payload.epoch,
        ownerUserId: payload.ownerUserId,
        expiresAt: payload.expiresAt,
        rotation: payload.rotation,
        clientId,
        sentAt,
      };
  }
}

/** Server-seitige Klartext-Felder des Requests (Reply/Thread, Anhang-Verknüpfung). */
function applyRequestMetadata(request: SendMessageRequest, payload: OutgoingPayload): void {
  if (
    payload.type === 'text' &&
    payload.replyToMessageId !== undefined &&
    payload.replyToMessageId !== null
  ) {
    request.replyToMessageId = payload.replyToMessageId;
  }
  // Ohne `attachmentIds` legt der Server keine `message_attachments`-Zeile an
  // und verweigert Konversationsmitgliedern später den Download (403).
  if (payload.type === 'file') {
    request.attachmentIds = payload.attachments.map((attachment) => attachment.attachmentId);
  }
}

function highestOneTimePrekeyId(prekeys: OneTimePrekeyPair[]): number {
  return prekeys.reduce((max, prekey) => Math.max(max, prekey.id), 0);
}

function isValidCallKeyValue(value: string): boolean {
  try {
    return base64UrlToBytes(value).length === CALL_KEY_BYTES;
  } catch {
    return false;
  }
}

function isUuid(value: string): boolean {
  return uuidSchema.safeParse(value).success;
}

/** TTL auf [1 min, 24 h] begrenzen (Default 6 h bei unbrauchbarem Wert). */
function clampCallKeyTtl(ttlMs: number): number {
  if (!Number.isFinite(ttlMs)) return DEFAULT_CALL_KEY_TTL_MS;
  return Math.min(Math.max(Math.trunc(ttlMs), MIN_CALL_KEY_TTL_MS), MAX_CALL_KEY_TTL_MS);
}

/** `session/<peerDeviceId>`; eigenes Gerät als Selbst-Sender-Kopie getrennt. */
function sessionKeyFor(peerDeviceId: string, myDeviceId: string): string {
  return peerDeviceId === myDeviceId ? `${peerDeviceId}|selfsend` : peerDeviceId;
}

function ownReceiverSnapshot(snapshot: SenderKeyStateSnapshot): SenderKeyStateSnapshot {
  return { ...snapshot, signingSecretKey: null, skippedKeys: [] };
}

function undecryptable(message: ChatMessage, reason: string): DecryptedEvent {
  return { type: 'undecryptable', message, reason };
}

function errorReason(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

function toBody(bytes: Uint8Array): BodyInit {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy;
}
