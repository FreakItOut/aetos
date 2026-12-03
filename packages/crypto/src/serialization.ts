import { z } from 'zod';
import { base64UrlSchema } from '@nexus/protocol';
import { base64UrlToBytes, bytesToBase64Url, utf8Encode } from './base64url';
import {
  identityStateSchema,
  prekeyStateSchema,
  PROTOCOL_VERSION,
  type Bytes,
  type IdentityKeyPair,
  type IdentityState,
  type OneTimePrekeyPair,
  type PrekeyState,
  type SignedPrekeyPair,
  type X3DHInitialMessage,
} from './types';
import { fail } from './errors';

/** Konvertierung zwischen Laufzeit-Objekten und at-rest-JSON (Key-Store). */

// ── X3DH-Initial-Message als opaker Wire-Blob ──────────────────────────
// Wie bei Signal reist die X3DH-Initial-Message auf der ersten Nachricht einer
// Session im Envelope mit; der Server behandelt sie als undurchsichtigen Blob.
// Wire-Format: base64url(utf8(JSON)) mit `version`, base64url-Schlüsseln (32 B)
// und numerischen Prekey-IDs; `oneTimePrekeyId` darf null sein.

const X3DH_KEY_LENGTH = 32;
/** Maximale Prekey-ID (Signal-Konvention, 31-Bit). */
const X3DH_ID_MAX = 2_147_483_647;

const x3dhInitialMessageWireSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  identityDhPublicKey: base64UrlSchema,
  identitySigningPublicKey: base64UrlSchema,
  ephemeralPublicKey: base64UrlSchema,
  signedPrekeyId: z.number().int().min(0).max(X3DH_ID_MAX),
  oneTimePrekeyId: z.number().int().min(0).max(X3DH_ID_MAX).nullable(),
});

/**
 * Serialisiert eine X3DH-Initial-Message zu base64url(utf8(JSON)).
 * Schlüssel werden als base64url-Strings (32 Byte) eingebettet.
 */
export function serializeInitialMessage(message: X3DHInitialMessage): string {
  assertX3dhKey(message.identityDhPublicKey, 'identityDhPublicKey');
  assertX3dhKey(message.identitySigningPublicKey, 'identitySigningPublicKey');
  assertX3dhKey(message.ephemeralPublicKey, 'ephemeralPublicKey');
  assertX3dhId(message.signedPrekeyId, 'signedPrekeyId');
  if (message.oneTimePrekeyId !== null) assertX3dhId(message.oneTimePrekeyId, 'oneTimePrekeyId');

  const wire = {
    version: PROTOCOL_VERSION,
    identityDhPublicKey: bytesToBase64Url(message.identityDhPublicKey),
    identitySigningPublicKey: bytesToBase64Url(message.identitySigningPublicKey),
    ephemeralPublicKey: bytesToBase64Url(message.ephemeralPublicKey),
    signedPrekeyId: message.signedPrekeyId,
    oneTimePrekeyId: message.oneTimePrekeyId,
  };
  return bytesToBase64Url(utf8Encode(JSON.stringify(wire)));
}

/**
 * Deserialisiert einen X3DH-Initial-Message-Blob.
 * Wirft `CryptoError('invalid_message')` bei kaputtem base64url, ungültigem
 * JSON, Zod-Validierungsfehlern (falsche Feldlängen 32/32/32), unbekannter
 * Version oder fehlenden Feldern.
 */
export function deserializeInitialMessage(encoded: string): X3DHInitialMessage {
  const parsed = x3dhInitialMessageWireSchema.safeParse(parseWireJson(encoded));
  if (!parsed.success) fail('invalid_message', 'X3DH-Initial-Message ist ungültig.');
  const value = parsed.data;
  return {
    identityDhPublicKey: decodeX3dhKey(value.identityDhPublicKey, 'identityDhPublicKey'),
    identitySigningPublicKey: decodeX3dhKey(
      value.identitySigningPublicKey,
      'identitySigningPublicKey',
    ),
    ephemeralPublicKey: decodeX3dhKey(value.ephemeralPublicKey, 'ephemeralPublicKey'),
    signedPrekeyId: value.signedPrekeyId,
    oneTimePrekeyId: value.oneTimePrekeyId,
  };
}

function parseWireJson(encoded: string): unknown {
  try {
    return JSON.parse(utf8DecodeStrict(base64UrlToBytes(encoded)));
  } catch {
    return fail('invalid_message', 'X3DH-Initial-Message ist kein gültiges base64url(JSON).');
  }
}

function utf8DecodeStrict(value: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(value);
}

function decodeX3dhKey(value: string, field: string): Bytes {
  let bytes: Uint8Array;
  try {
    bytes = base64UrlToBytes(value);
  } catch {
    return fail('invalid_message', `${field} ist kein gültiges base64url.`);
  }
  if (bytes.length !== X3DH_KEY_LENGTH) {
    fail('invalid_message', `${field} muss ${X3DH_KEY_LENGTH} Byte haben.`);
  }
  return bytes;
}

function assertX3dhKey(value: Bytes, field: string): void {
  if (!(value instanceof Uint8Array) || value.length !== X3DH_KEY_LENGTH) {
    fail('invalid_message', `${field} muss ${X3DH_KEY_LENGTH} Byte haben.`);
  }
}

function assertX3dhId(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > X3DH_ID_MAX) {
    fail('invalid_message', `${field} muss eine ganze Zahl zwischen 0 und ${X3DH_ID_MAX} sein.`);
  }
}

export function identityToState(identity: IdentityKeyPair): IdentityState {
  return {
    version: 1,
    dhPublicKey: bytesToBase64Url(identity.dhPublicKey),
    dhSecretKey: bytesToBase64Url(identity.dhSecretKey),
    signingPublicKey: bytesToBase64Url(identity.signingPublicKey),
    signingSecretKey: bytesToBase64Url(identity.signingSecretKey),
  };
}

export function identityFromState(state: unknown): IdentityKeyPair {
  const parsed = identityStateSchema.safeParse(state);
  if (!parsed.success) fail('state_error', 'Gespeicherte Identität ist beschädigt.');
  const value = parsed.data;
  return {
    dhPublicKey: base64UrlToBytes(value.dhPublicKey),
    dhSecretKey: base64UrlToBytes(value.dhSecretKey),
    signingPublicKey: base64UrlToBytes(value.signingPublicKey),
    signingSecretKey: base64UrlToBytes(value.signingSecretKey),
  };
}

export function prekeysToState(input: {
  signedPrekey: SignedPrekeyPair;
  oneTimePrekeys: OneTimePrekeyPair[];
}): PrekeyState {
  return {
    version: 1,
    signedPrekey: {
      id: input.signedPrekey.id,
      publicKey: bytesToBase64Url(input.signedPrekey.publicKey),
      secretKey: bytesToBase64Url(input.signedPrekey.secretKey),
      signature: bytesToBase64Url(input.signedPrekey.signature),
      createdAt: input.signedPrekey.createdAt,
    },
    oneTimePrekeys: input.oneTimePrekeys.map((prekey) => ({
      id: prekey.id,
      publicKey: bytesToBase64Url(prekey.publicKey),
      secretKey: bytesToBase64Url(prekey.secretKey),
      createdAt: prekey.createdAt,
    })),
  };
}

export function prekeysFromState(state: unknown): {
  signedPrekey: SignedPrekeyPair;
  oneTimePrekeys: OneTimePrekeyPair[];
} {
  const parsed = prekeyStateSchema.safeParse(state);
  if (!parsed.success) fail('state_error', 'Gespeicherte Prekeys sind beschädigt.');
  const value = parsed.data;
  return {
    signedPrekey: {
      id: value.signedPrekey.id,
      publicKey: base64UrlToBytes(value.signedPrekey.publicKey),
      secretKey: base64UrlToBytes(value.signedPrekey.secretKey),
      signature: base64UrlToBytes(value.signedPrekey.signature),
      createdAt: value.signedPrekey.createdAt,
    },
    oneTimePrekeys: value.oneTimePrekeys.map((prekey) => ({
      id: prekey.id,
      publicKey: base64UrlToBytes(prekey.publicKey),
      secretKey: base64UrlToBytes(prekey.secretKey),
      createdAt: prekey.createdAt,
    })),
  };
}
