import {
  assertLength,
  bytesToBase64Url,
  bytesEqual,
  base64UrlToBytes,
  utf8Encode,
} from './base64url';
import { fail } from './errors';
import {
  aeadDecrypt,
  aeadEncrypt,
  generateX25519KeyPair,
  hkdfSha256,
  hmacSha256,
  randomBytes,
  x25519SharedSecret,
} from './primitives';
import {
  ratchetStateSchema,
  type Bytes,
  type RatchetHeader,
  type RatchetState,
} from './types';

/**
 * Double Ratchet nach der Signal-Spec (Kapitel „Double Ratchet with header
 * encryption"), mit XChaCha20-Poly1305 statt AES-GCM und eigenen
 * Domänentrennungs-Strings.
 *
 *   KDF_RK(rootKey, dhOut) = HKDF-SHA256(dhOut, salt=rootKey,
 *                                         info="NexusRatchet-RK-v1", 64 B)
 *                            → (rootKey', chainKey)
 *   KDF_CK(ck)             = (HMAC-SHA256(ck, 0x01), HMAC-SHA256(ck, 0x02))
 *                            → (ck', messageKey)
 *
 * Jede Nachricht trägt die zugehörige Nonce im Header; die AD (Identitäten
 * beider Seiten) wird in jedem AEAD-Aufruf gebunden.
 */

const MAX_SKIP = 1_000;
const MAX_SKIP_TOTAL = 2_000;
const SKIPPED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MESSAGE_KEY_CONST = Uint8Array.of(0x02);
const CHAIN_KEY_CONST = Uint8Array.of(0x01);
const RK_INFO = utf8Encode('NexusRatchet-RK-v1');
const HEADER_VERSION = 1;

interface SkippedKey {
  messageKey: Bytes;
  createdAt: number;
}

export interface RatchetEncryptResult {
  header: RatchetHeader;
  ciphertext: Bytes;
}

export class DoubleRatchetSession {
  #rootKey: Bytes;
  #dhSelf: { publicKey: Bytes; secretKey: Bytes };
  #dhRemote: Bytes | null;
  #sendChainKey: Bytes | null;
  #receiveChainKey: Bytes | null;
  #sendCount: number;
  #receiveCount: number;
  #previousSendCount: number;
  #associatedData: Bytes;
  #skipped = new Map<string, Map<number, SkippedKey>>();

  private constructor(init: {
    rootKey: Bytes;
    dhSelf: { publicKey: Bytes; secretKey: Bytes };
    dhRemote: Bytes | null;
    sendChainKey: Bytes | null;
    receiveChainKey: Bytes | null;
    sendCount?: number;
    receiveCount?: number;
    previousSendCount?: number;
    associatedData: Bytes;
  }) {
    this.#rootKey = init.rootKey;
    this.#dhSelf = init.dhSelf;
    this.#dhRemote = init.dhRemote;
    this.#sendChainKey = init.sendChainKey;
    this.#receiveChainKey = init.receiveChainKey;
    this.#sendCount = init.sendCount ?? 0;
    this.#receiveCount = init.receiveCount ?? 0;
    this.#previousSendCount = init.previousSendCount ?? 0;
    this.#associatedData = init.associatedData;
  }

  /**
   * Initiator (Alice): erzeugt ein frisches Ratchet-Keypair und leitet die
   * erste Sende-Kette aus `DH(Ratchet_A, SPK_B)` ab.
   */
  static initializeInitiator(options: {
    sharedSecret: Bytes;
    associatedData: Bytes;
    remoteRatchetPublicKey: Bytes;
  }): DoubleRatchetSession {
    assertLength(options.sharedSecret, 32, 'Shared Secret');
    assertLength(options.remoteRatchetPublicKey, 32, 'Remote-Ratchet-Key');
    if (options.associatedData.length === 0) {
      fail('invalid_message', 'Associated Data fehlt.');
    }
    const dhSelf = generateX25519KeyPair();
    const dhOut = x25519SharedSecret(dhSelf.secretKey, options.remoteRatchetPublicKey);
    const { rootKey, chainKey } = kdfRootKey(options.sharedSecret, dhOut);
    return new DoubleRatchetSession({
      rootKey,
      dhSelf,
      dhRemote: options.remoteRatchetPublicKey,
      sendChainKey: chainKey,
      receiveChainKey: null,
      associatedData: options.associatedData,
    });
  }

  /**
   * Responder (Bob): startet mit dem Signed Prekey als initialem
   * Ratchet-Keypair; die erste eingehende Nachricht löst den DH-Ratchet aus.
   */
  static initializeResponder(options: {
    sharedSecret: Bytes;
    associatedData: Bytes;
    signedPrekey: { publicKey: Bytes; secretKey: Bytes };
  }): DoubleRatchetSession {
    assertLength(options.sharedSecret, 32, 'Shared Secret');
    assertLength(options.signedPrekey.publicKey, 32, 'Signed-Prekey-Public');
    assertLength(options.signedPrekey.secretKey, 32, 'Signed-Prekey-Secret');
    if (options.associatedData.length === 0) {
      fail('invalid_message', 'Associated Data fehlt.');
    }
    return new DoubleRatchetSession({
      rootKey: options.sharedSecret,
      dhSelf: {
        publicKey: options.signedPrekey.publicKey,
        secretKey: options.signedPrekey.secretKey,
      },
      dhRemote: null,
      sendChainKey: null,
      receiveChainKey: null,
      associatedData: options.associatedData,
    });
  }

  get canSend(): boolean {
    return this.#sendChainKey !== null;
  }

  get sendCount(): number {
    return this.#sendCount;
  }

  get receiveCount(): number {
    return this.#receiveCount;
  }

  encrypt(plaintext: Bytes): RatchetEncryptResult {
    this.#pruneSkipped();
    if (!this.#sendChainKey) {
      fail(
        'state_error',
        'Sende-Kette noch nicht initialisiert. Als Responder zuerst eine Nachricht empfangen.',
      );
    }
    const { chainKey, messageKey } = kdfChainKey(this.#sendChainKey);
    this.#sendChainKey = chainKey;

    const nonce = randomBytes(24);
    const header: RatchetHeader = {
      dh: this.#dhSelf.publicKey,
      previousChainLength: this.#previousSendCount,
      messageNumber: this.#sendCount,
      nonce,
    };
    this.#sendCount += 1;
    const ciphertext = aeadEncrypt(messageKey, nonce, plaintext, this.#associatedData);
    return { header, ciphertext };
  }

  decrypt(header: RatchetHeader, ciphertext: Bytes): Bytes {
    this.#pruneSkipped();
    validateHeader(header);

    // 1) Bereits ausgelagerter Message-Key für genau diese Kombination?
    const skippedForDh = this.#skipped.get(dhKey(header.dh));
    const cached = skippedForDh?.get(header.messageNumber);
    if (cached) {
      skippedForDh!.delete(header.messageNumber);
      if (skippedForDh!.size === 0) this.#skipped.delete(dhKey(header.dh));
      return aeadDecrypt(cached.messageKey, header.nonce, ciphertext, this.#associatedData);
    }

    // 2) Neuer Ratchet-Key der Gegenseite → erst alte Kette auslagern,
    //    dann einen DH-Ratchet durchführen.
    if (!this.#dhRemote || !bytesEqual(header.dh, this.#dhRemote)) {
      this.#skipMessageKeys(header.previousChainLength);
      this.#dhRatchet(header.dh);
    }

    // 3) Nachricht aus der Vergangenheit ist ein Replay (Key wurde gelöscht).
    if (header.messageNumber < this.#receiveCount) {
      fail('replay', 'Nachricht wurde bereits verarbeitet oder ist zu alt.');
    }

    // 4) Fehlende Nachrichten derselben Kette auslagern.
    this.#skipMessageKeys(header.messageNumber);

    if (!this.#receiveChainKey) {
      fail('state_error', 'Empfangs-Kette nicht initialisiert.');
    }
    const { chainKey, messageKey } = kdfChainKey(this.#receiveChainKey);
    this.#receiveChainKey = chainKey;
    this.#receiveCount += 1;
    return aeadDecrypt(messageKey, header.nonce, ciphertext, this.#associatedData);
  }

  // ── Ratchet-Interna ────────────────────────────────────────────────────

  #skipMessageKeys(until: number): void {
    if (until <= this.#receiveCount) return;
    if (!this.#receiveChainKey || !this.#dhRemote) {
      fail('state_error', 'Empfangs-Kette nicht initialisiert.');
    }
    const count = until - this.#receiveCount;
    if (count > MAX_SKIP) {
      fail('skipped_limit', 'Zu viele übersprungene Nachrichten in einer Kette.');
    }
    if (this.#skippedTotal() + count > MAX_SKIP_TOTAL) {
      fail('skipped_limit', 'Zu viele ausgelagerte Nachrichtenschlüssel.');
    }

    let chainKey = this.#receiveChainKey;
    const dh = this.#dhRemote;
    let number = this.#receiveCount;
    const now = Date.now();
    while (number < until) {
      const step = kdfChainKey(chainKey);
      chainKey = step.chainKey;
      this.#storeSkipped(dh, number, step.messageKey, now);
      number += 1;
    }
    this.#receiveChainKey = chainKey;
    this.#receiveCount = number;
  }

  #dhRatchet(remotePublicKey: Bytes): void {
    this.#previousSendCount = this.#sendCount;
    this.#sendCount = 0;
    this.#receiveCount = 0;
    this.#dhRemote = remotePublicKey;

    const receiveDh = x25519SharedSecret(this.#dhSelf.secretKey, remotePublicKey);
    const receiveStep = kdfRootKey(this.#rootKey, receiveDh);
    this.#rootKey = receiveStep.rootKey;
    this.#receiveChainKey = receiveStep.chainKey;

    const nextSelf = generateX25519KeyPair();
    const sendDh = x25519SharedSecret(nextSelf.secretKey, remotePublicKey);
    const sendStep = kdfRootKey(this.#rootKey, sendDh);
    this.#rootKey = sendStep.rootKey;
    this.#sendChainKey = sendStep.chainKey;
    this.#dhSelf = nextSelf;
  }

  #storeSkipped(dh: Bytes, messageNumber: number, messageKey: Bytes, createdAt: number): void {
    const key = dhKey(dh);
    const existing = this.#skipped.get(key) ?? new Map<number, SkippedKey>();
    existing.set(messageNumber, { messageKey, createdAt });
    this.#skipped.set(key, existing);
  }

  #skippedTotal(): number {
    let total = 0;
    for (const keys of this.#skipped.values()) total += keys.size;
    return total;
  }

  #pruneSkipped(now = Date.now()): void {
    for (const [dh, keys] of this.#skipped) {
      for (const [number, entry] of keys) {
        if (now - entry.createdAt > SKIPPED_TTL_MS) keys.delete(number);
      }
      if (keys.size === 0) this.#skipped.delete(dh);
    }
  }

  // ── Persistenz ─────────────────────────────────────────────────────────

  toState(): RatchetState {
    return {
      version: 1,
      rootKey: bytesToBase64Url(this.#rootKey),
      dhSelfPublicKey: bytesToBase64Url(this.#dhSelf.publicKey),
      dhSelfSecretKey: bytesToBase64Url(this.#dhSelf.secretKey),
      dhRemotePublicKey: this.#dhRemote ? bytesToBase64Url(this.#dhRemote) : null,
      sendChainKey: this.#sendChainKey ? bytesToBase64Url(this.#sendChainKey) : null,
      receiveChainKey: this.#receiveChainKey
        ? bytesToBase64Url(this.#receiveChainKey)
        : null,
      sendCount: this.#sendCount,
      receiveCount: this.#receiveCount,
      previousSendCount: this.#previousSendCount,
      associatedData: bytesToBase64Url(this.#associatedData),
      skippedKeys: [...this.#skipped.entries()].map(([dh, keys]) => ({
        dhPublicKey: dh,
        keys: [...keys.entries()].map(([messageNumber, entry]) => ({
          messageNumber,
          messageKey: bytesToBase64Url(entry.messageKey),
          createdAt: entry.createdAt,
        })),
      })),
    };
  }

  static fromState(state: unknown): DoubleRatchetSession {
    const parsed = ratchetStateSchema.safeParse(state);
    if (!parsed.success) {
      fail('state_error', 'Gespeicherter Ratchet-State ist beschädigt.');
    }
    const value = parsed.data;
    const session = new DoubleRatchetSession({
      rootKey: base64UrlToBytes(value.rootKey),
      dhSelf: {
        publicKey: base64UrlToBytes(value.dhSelfPublicKey),
        secretKey: base64UrlToBytes(value.dhSelfSecretKey),
      },
      dhRemote: value.dhRemotePublicKey
        ? base64UrlToBytes(value.dhRemotePublicKey)
        : null,
      sendChainKey: value.sendChainKey ? base64UrlToBytes(value.sendChainKey) : null,
      receiveChainKey: value.receiveChainKey
        ? base64UrlToBytes(value.receiveChainKey)
        : null,
      sendCount: value.sendCount,
      receiveCount: value.receiveCount,
      previousSendCount: value.previousSendCount,
      associatedData: base64UrlToBytes(value.associatedData),
    });
    for (const group of value.skippedKeys) {
      const keys = new Map<number, SkippedKey>();
      for (const entry of group.keys) {
        keys.set(entry.messageNumber, {
          messageKey: base64UrlToBytes(entry.messageKey),
          createdAt: entry.createdAt,
        });
      }
      session.#skipped.set(group.dhPublicKey, keys);
    }
    return session;
  }
}

// ── Header-Wire-Format ───────────────────────────────────────────────────

/**
 * Kompaktes Format (65 Byte, base64url):
 *   version(1) | dh(32) | previousChainLength(4, BE) | messageNumber(4, BE) | nonce(24)
 */
export function serializeHeader(header: RatchetHeader): string {
  validateHeader(header);
  const out = new Uint8Array(1 + 32 + 4 + 4 + 24);
  out[0] = HEADER_VERSION;
  out.set(header.dh, 1);
  const view = new DataView(out.buffer);
  view.setUint32(33, header.previousChainLength, false);
  view.setUint32(37, header.messageNumber, false);
  out.set(header.nonce, 41);
  return bytesToBase64Url(out);
}

export function deserializeHeader(encoded: string): RatchetHeader {
  const bytes = base64UrlToBytes(encoded);
  if (bytes.length !== 65) fail('invalid_message', 'Ratchet-Header hat falsche Länge.');
  if (bytes[0] !== HEADER_VERSION) fail('unsupported_version', 'Unbekannte Header-Version.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const header: RatchetHeader = {
    dh: bytes.slice(1, 33),
    previousChainLength: view.getUint32(33, false),
    messageNumber: view.getUint32(37, false),
    nonce: bytes.slice(41, 65),
  };
  validateHeader(header);
  return header;
}

// ── KDFs ─────────────────────────────────────────────────────────────────

function kdfRootKey(
  rootKey: Bytes,
  dhOutput: Bytes,
): { rootKey: Bytes; chainKey: Bytes } {
  const output = hkdfSha256(dhOutput, rootKey, RK_INFO, 64);
  return { rootKey: output.slice(0, 32), chainKey: output.slice(32, 64) };
}

function kdfChainKey(chainKey: Bytes): { chainKey: Bytes; messageKey: Bytes } {
  return {
    chainKey: hmacSha256(chainKey, CHAIN_KEY_CONST),
    messageKey: hmacSha256(chainKey, MESSAGE_KEY_CONST),
  };
}

function validateHeader(header: RatchetHeader): void {
  assertLength(header.dh, 32, 'Ratchet-Header DH-Key');
  assertLength(header.nonce, 24, 'Ratchet-Header Nonce');
  if (
    !Number.isSafeInteger(header.previousChainLength) ||
    header.previousChainLength < 0 ||
    !Number.isSafeInteger(header.messageNumber) ||
    header.messageNumber < 0
  ) {
    fail('invalid_message', 'Ungültige Zähler im Ratchet-Header.');
  }
}

function dhKey(dh: Bytes): string {
  return bytesToBase64Url(dh);
}
