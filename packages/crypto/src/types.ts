import { z } from 'zod';
import { base64UrlSchema } from '@nexus/protocol';

/** X25519/Ed25519-Schlüssel, Signaturen und Chain-Keys werden als Bytes gehalten. */
export type Bytes = Uint8Array;

export const PROTOCOL_VERSION = 1;

export interface IdentityKeyPair {
  /** X25519 — für DH (X3DH, Double Ratchet). */
  readonly dhPublicKey: Bytes;
  readonly dhSecretKey: Bytes;
  /** Ed25519 — für Signaturen (Signed Prekeys, Safety Numbers). */
  readonly signingPublicKey: Bytes;
  readonly signingSecretKey: Bytes;
}

export interface SignedPrekeyPair {
  readonly id: number;
  readonly publicKey: Bytes;
  readonly secretKey: Bytes;
  /** Ed25519-Signatur (64 B) über `publicKey`. */
  readonly signature: Bytes;
  readonly createdAt: number;
}

export interface OneTimePrekeyPair {
  readonly id: number;
  readonly publicKey: Bytes;
  readonly secretKey: Bytes;
  readonly createdAt: number;
}

export interface OneTimePrekeyPublic {
  readonly id: number;
  readonly publicKey: Bytes;
}

export interface SignedPrekeyPublic {
  readonly id: number;
  readonly publicKey: Bytes;
  readonly signature: Bytes;
}

/** Was ein Sender vom Server erhält, um per X3DH eine Session aufzubauen. */
export interface PrekeyBundlePublic {
  readonly identityDhPublicKey: Bytes;
  readonly identitySigningPublicKey: Bytes;
  readonly registrationId: number;
  readonly signedPrekey: SignedPrekeyPublic;
  readonly oneTimePrekey: OneTimePrekeyPublic | null;
}

/** Zusatzdaten der ersten X3DH-Nachricht (nicht geheim). */
export interface X3DHInitialMessage {
  readonly identityDhPublicKey: Bytes;
  /** Ed25519-Key des Senders — für Safety Number und AD-Bindung. */
  readonly identitySigningPublicKey: Bytes;
  readonly ephemeralPublicKey: Bytes;
  readonly signedPrekeyId: number;
  readonly oneTimePrekeyId: number | null;
}

export interface RatchetHeader {
  readonly dh: Bytes; // 32 B Public Key des Senders (Ratchet-Key)
  readonly previousChainLength: number;
  readonly messageNumber: number;
  readonly nonce: Bytes; // 24 B XChaCha20-Poly1305
}

// ── Serialisierungs-Schemas (at-rest im Key-Store, JSON + base64url) ─────

export const identityStateSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  dhPublicKey: base64UrlSchema,
  dhSecretKey: base64UrlSchema,
  signingPublicKey: base64UrlSchema,
  signingSecretKey: base64UrlSchema,
});
export type IdentityState = z.infer<typeof identityStateSchema>;

export const signedPrekeyStateSchema = z.object({
  id: z.number().int(),
  publicKey: base64UrlSchema,
  secretKey: base64UrlSchema,
  signature: base64UrlSchema,
  createdAt: z.number().int(),
});

export const oneTimePrekeyStateSchema = z.object({
  id: z.number().int(),
  publicKey: base64UrlSchema,
  secretKey: base64UrlSchema,
  createdAt: z.number().int(),
});

export const prekeyStateSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  signedPrekey: signedPrekeyStateSchema,
  oneTimePrekeys: z.array(oneTimePrekeyStateSchema),
});
export type PrekeyState = z.infer<typeof prekeyStateSchema>;

export const skippedMessageKeySchema = z.object({
  messageNumber: z.number().int(),
  messageKey: base64UrlSchema,
  createdAt: z.number().int(),
});

export const ratchetStateSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  rootKey: base64UrlSchema,
  dhSelfPublicKey: base64UrlSchema,
  dhSelfSecretKey: base64UrlSchema,
  dhRemotePublicKey: base64UrlSchema.nullable(),
  sendChainKey: base64UrlSchema.nullable(),
  receiveChainKey: base64UrlSchema.nullable(),
  sendCount: z.number().int(),
  receiveCount: z.number().int(),
  previousSendCount: z.number().int(),
  associatedData: base64UrlSchema,
  skippedKeys: z.array(
    z.object({
      dhPublicKey: base64UrlSchema,
      keys: z.array(skippedMessageKeySchema),
    }),
  ),
});
export type RatchetState = z.infer<typeof ratchetStateSchema>;

export const senderKeyStateSchema = z.object({
  version: z.literal(PROTOCOL_VERSION),
  groupId: z.string().min(1).max(128),
  epoch: z.number().int().min(0),
  chainKey: base64UrlSchema,
  iteration: z.number().int().min(0),
  signingPublicKey: base64UrlSchema,
  signingSecretKey: base64UrlSchema.nullable(),
  skippedKeys: z.array(skippedMessageKeySchema),
});
export type SenderKeyStateSnapshot = z.infer<typeof senderKeyStateSchema>;
