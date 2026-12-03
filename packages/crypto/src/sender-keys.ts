import {
  assertLength,
  bytesToBase64Url,
  bytesEqual,
  base64UrlToBytes,
  concatBytes,
  utf8Encode,
} from './base64url';
import { fail } from './errors';
import {
  aeadDecrypt,
  aeadEncrypt,
  ed25519Sign,
  ed25519Verify,
  generateEd25519KeyPair,
  hmacSha256,
  randomBytes,
} from './primitives';
import {
  senderKeyStateSchema,
  type Bytes,
  type SenderKeyStateSnapshot,
} from './types';

/**
 * Sender Keys für Gruppen (Signal-Stil, ohne MLS):
 *
 *  - Jedes Sender-Gerät besitzt pro Gruppe und Epoche einen Chain-Key und
 *    ein Ed25519-Signaturpaar.
 *  - Die Verteilung (`toDistribution`) läuft **verschlüsselt** über die
 *    bestehenden 1:1-Double-Ratchet-Sessions zu jedem Empfänger-Gerät.
 *  - Nachrichten werden mit dem eigenen Chain-Key verschlüsselt und mit dem
 *    Signature-Key signiert → ein Ciphertext für die ganze Gruppe, aber
 *    fälschungssicher (kein Fremd-Spoofing).
 *  - Bei Mitgliedschaftsänderungen wird die Epoche erhöht und ein neuer
 *    Sender Key verteilt; alte Epochen werden nicht weiter verwendet.
 *
 * Chain-Ratchet: (ck', mk) = (HMAC(ck, 0x01), HMAC(ck, 0x02))
 */
const MESSAGE_KEY_CONST = Uint8Array.of(0x02);
const CHAIN_KEY_CONST = Uint8Array.of(0x01);
const SIG_CONTEXT = utf8Encode('NexusSenderKeySig-v1');
const MAX_SKIP = 1_000;
const MAX_SKIP_TOTAL = 2_000;
const SKIPPED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MESSAGE_VERSION = 1;

export interface SenderKeyDistribution {
  groupId: string;
  epoch: number;
  chainKey: Bytes;
  signingPublicKey: Bytes;
}

export interface SenderKeyMessage {
  version: number;
  groupId: string;
  epoch: number;
  iteration: number;
  nonce: Bytes;
  ciphertext: Bytes;
  signature: Bytes;
}

export interface SenderKeyMessageJson {
  version: number;
  groupId: string;
  epoch: number;
  iteration: number;
  nonce: string;
  ciphertext: string;
  signature: string;
}

interface SkippedKey {
  messageKey: Bytes;
  createdAt: number;
}

export class SenderKeyState {
  #groupId: string;
  #epoch: number;
  #chainKey: Bytes;
  #iteration: number;
  #signingPublicKey: Bytes;
  #signingSecretKey: Bytes | null;
  #skipped = new Map<number, SkippedKey>();

  private constructor(init: {
    groupId: string;
    epoch: number;
    chainKey: Bytes;
    iteration: number;
    signingPublicKey: Bytes;
    signingSecretKey: Bytes | null;
  }) {
    this.#groupId = init.groupId;
    this.#epoch = init.epoch;
    this.#chainKey = init.chainKey;
    this.#iteration = init.iteration;
    this.#signingPublicKey = init.signingPublicKey;
    this.#signingSecretKey = init.signingSecretKey;
  }

  static create(options: { groupId: string; epoch: number }): SenderKeyState {
    if (options.groupId.length === 0) fail('invalid_message', 'groupId fehlt.');
    const signing = generateEd25519KeyPair();
    return new SenderKeyState({
      groupId: options.groupId,
      epoch: options.epoch,
      chainKey: randomBytes(32),
      iteration: 0,
      signingPublicKey: signing.publicKey,
      signingSecretKey: signing.secretKey,
    });
  }

  /** Empfängerseite: erhält den Chain-Key über einen 1:1-Kanal. */
  static fromDistribution(distribution: SenderKeyDistribution): SenderKeyState {
    assertLength(distribution.chainKey, 32, 'Sender-Key Chain-Key');
    assertLength(distribution.signingPublicKey, 32, 'Sender-Key Signing-Public-Key');
    return new SenderKeyState({
      groupId: distribution.groupId,
      epoch: distribution.epoch,
      chainKey: distribution.chainKey,
      iteration: 0,
      signingPublicKey: distribution.signingPublicKey,
      signingSecretKey: null,
    });
  }

  static fromState(state: unknown): SenderKeyState {
    const parsed = senderKeyStateSchema.safeParse(state);
    if (!parsed.success) {
      fail('state_error', 'Gespeicherter Sender-Key-State ist beschädigt.');
    }
    const value = parsed.data;
    const session = new SenderKeyState({
      groupId: value.groupId,
      epoch: value.epoch,
      chainKey: base64UrlToBytes(value.chainKey),
      iteration: value.iteration,
      signingPublicKey: base64UrlToBytes(value.signingPublicKey),
      signingSecretKey: value.signingSecretKey
        ? base64UrlToBytes(value.signingSecretKey)
        : null,
    });
    for (const entry of value.skippedKeys) {
      session.#skipped.set(entry.messageNumber, {
        messageKey: base64UrlToBytes(entry.messageKey),
        createdAt: entry.createdAt,
      });
    }
    return session;
  }

  get epoch(): number {
    return this.#epoch;
  }

  get groupId(): string {
    return this.#groupId;
  }

  get iteration(): number {
    return this.#iteration;
  }

  get canEncrypt(): boolean {
    return this.#signingSecretKey !== null;
  }

  toDistribution(): SenderKeyDistribution {
    return {
      groupId: this.#groupId,
      epoch: this.#epoch,
      chainKey: this.#chainKey,
      signingPublicKey: this.#signingPublicKey,
    };
  }

  encrypt(plaintext: Bytes): SenderKeyMessage {
    this.#pruneSkipped();
    if (!this.#signingSecretKey) {
      fail('state_error', 'Dieses Sender-Key-State darf nicht verschlüsseln (Empfänger).');
    }
    const { chainKey, messageKey } = kdfChainKey(this.#chainKey);
    this.#chainKey = chainKey;
    const iteration = this.#iteration;
    this.#iteration += 1;

    const nonce = randomBytes(24);
    const ciphertext = aeadEncrypt(messageKey, nonce, plaintext, this.#signatureContext(iteration));
    const signature = ed25519Sign(
      this.#signedPayload(iteration, nonce, ciphertext),
      this.#signingSecretKey,
    );
    return {
      version: MESSAGE_VERSION,
      groupId: this.#groupId,
      epoch: this.#epoch,
      iteration,
      nonce,
      ciphertext,
      signature,
    };
  }

  decrypt(message: SenderKeyMessage): Bytes {
    this.#pruneSkipped();
    validateMessage(message);

    if (message.groupId !== this.#groupId) {
      fail('invalid_message', 'Sender-Key-Nachricht gehört zu einer anderen Gruppe.');
    }
    if (message.epoch !== this.#epoch) {
      fail('unknown_epoch', 'Nachricht stammt aus einer anderen Gruppen-Epoche.');
    }
    if (
      !ed25519Verify(
        this.#signedPayload(message.iteration, message.nonce, message.ciphertext),
        message.signature,
        this.#signingPublicKey,
      )
    ) {
      fail('invalid_signature', 'Sender-Key-Signatur ist ungültig.');
    }

    const skipped = this.#skipped.get(message.iteration);
    if (skipped) {
      this.#skipped.delete(message.iteration);
      return aeadDecrypt(
        skipped.messageKey,
        message.nonce,
        message.ciphertext,
        this.#signatureContext(message.iteration),
      );
    }

    if (message.iteration < this.#iteration) {
      fail('replay', 'Sender-Key-Nachricht wurde bereits verarbeitet.');
    }
    this.#skipUntil(message.iteration);
    if (message.iteration !== this.#iteration) {
      fail('state_error', 'Sender-Key-Iteration inkonsistent.');
    }
    const { chainKey, messageKey } = kdfChainKey(this.#chainKey);
    this.#chainKey = chainKey;
    this.#iteration += 1;
    return aeadDecrypt(
      messageKey,
      message.nonce,
      message.ciphertext,
      this.#signatureContext(message.iteration),
    );
  }

  toState(): SenderKeyStateSnapshot {
    return {
      version: 1,
      groupId: this.#groupId,
      epoch: this.#epoch,
      chainKey: bytesToBase64Url(this.#chainKey),
      iteration: this.#iteration,
      signingPublicKey: bytesToBase64Url(this.#signingPublicKey),
      signingSecretKey: this.#signingSecretKey
        ? bytesToBase64Url(this.#signingSecretKey)
        : null,
      skippedKeys: [...this.#skipped.entries()].map(([messageNumber, entry]) => ({
        messageNumber,
        messageKey: bytesToBase64Url(entry.messageKey),
        createdAt: entry.createdAt,
      })),
    };
  }

  #skipUntil(until: number): void {
    const count = until - this.#iteration;
    if (count <= 0) return;
    if (count > MAX_SKIP) fail('skipped_limit', 'Zu viele übersprungene Sender-Key-Nachrichten.');
    if (this.#skipped.size + count > MAX_SKIP_TOTAL) {
      fail('skipped_limit', 'Zu viele ausgelagerte Sender-Key-Nachrichtenschlüssel.');
    }
    let chainKey = this.#chainKey;
    let number = this.#iteration;
    const now = Date.now();
    while (number < until) {
      const step = kdfChainKey(chainKey);
      chainKey = step.chainKey;
      this.#skipped.set(number, { messageKey: step.messageKey, createdAt: now });
      number += 1;
    }
    this.#chainKey = chainKey;
    this.#iteration = number;
  }

  #pruneSkipped(now = Date.now()): void {
    for (const [number, entry] of this.#skipped) {
      if (now - entry.createdAt > SKIPPED_TTL_MS) this.#skipped.delete(number);
    }
  }

  #signatureContext(iteration: number): Bytes {
    return concatBytes(
      SIG_CONTEXT,
      utf8Encode(this.#groupId),
      uint32(this.#epoch),
      uint32(iteration),
    );
  }

  #signedPayload(iteration: number, nonce: Bytes, ciphertext: Bytes): Bytes {
    return concatBytes(this.#signatureContext(iteration), nonce, ciphertext);
  }
}

/** Wire-Format für Phase 3 (Envelope-Feld, base64url). */
export function senderKeyMessageToJson(message: SenderKeyMessage): SenderKeyMessageJson {
  validateMessage(message);
  return {
    version: message.version,
    groupId: message.groupId,
    epoch: message.epoch,
    iteration: message.iteration,
    nonce: bytesToBase64Url(message.nonce),
    ciphertext: bytesToBase64Url(message.ciphertext),
    signature: bytesToBase64Url(message.signature),
  };
}

export function senderKeyMessageFromJson(json: SenderKeyMessageJson): SenderKeyMessage {
  const message: SenderKeyMessage = {
    version: json.version,
    groupId: json.groupId,
    epoch: json.epoch,
    iteration: json.iteration,
    nonce: base64UrlToBytes(json.nonce),
    ciphertext: base64UrlToBytes(json.ciphertext),
    signature: base64UrlToBytes(json.signature),
  };
  validateMessage(message);
  return message;
}

function validateMessage(message: SenderKeyMessage): void {
  if (message.version !== MESSAGE_VERSION) {
    fail('unsupported_version', 'Unbekannte Sender-Key-Nachrichtenversion.');
  }
  if (typeof message.groupId !== 'string' || message.groupId.length === 0) {
    fail('invalid_message', 'groupId fehlt.');
  }
  if (
    !Number.isSafeInteger(message.epoch) ||
    message.epoch < 0 ||
    !Number.isSafeInteger(message.iteration) ||
    message.iteration < 0
  ) {
    fail('invalid_message', 'Ungültige Epoche/Iteration.');
  }
  assertLength(message.nonce, 24, 'Sender-Key-Nonce');
  assertLength(message.signature, 64, 'Sender-Key-Signatur');
  if (message.ciphertext.length < 16) {
    fail('invalid_message', 'Sender-Key-Ciphertext zu kurz.');
  }
}

function kdfChainKey(chainKey: Bytes): { chainKey: Bytes; messageKey: Bytes } {
  return {
    chainKey: hmacSha256(chainKey, CHAIN_KEY_CONST),
    messageKey: hmacSha256(chainKey, MESSAGE_KEY_CONST),
  };
}

function uint32(value: number): Bytes {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

/** Nur für Tests/Anzeige: Gleiche Distribution? */
export function distributionsEqual(
  a: SenderKeyDistribution,
  b: SenderKeyDistribution,
): boolean {
  return (
    a.groupId === b.groupId &&
    a.epoch === b.epoch &&
    bytesEqual(a.chainKey, b.chainKey) &&
    bytesEqual(a.signingPublicKey, b.signingPublicKey)
  );
}
