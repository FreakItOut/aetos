import { z } from 'zod';
import {
  base64UrlSchema,
  devicePlatformSchema,
  isoTimestampSchema,
  uuidSchema,
} from './common';

/**
 * Signierte Prekeys und E2EE-Schlüsselbund-Verträge.
 *
 * Alle Schlüssel werden als **unpadded base64url** übertragen. Der Server
 * behandelt sie als undurchsichtige Bytes (32 B Public Keys, 64 B Signaturen);
 * die kryptografische Prüfung der Signed-Prekey-Signatur erfolgt ausschließlich
 * im Client (siehe @nexus/crypto/x3dh).
 */
export const keyIdSchema = z.number().int().min(0).max(2_147_483_647);

export const signedPrekeySchema = z.object({
  id: keyIdSchema,
  /** X25519-Public-Key (32 Byte) */
  publicKey: base64UrlSchema,
  /** Ed25519-Signatur über den Public-Key (64 Byte) */
  signature: base64UrlSchema,
});
export type SignedPrekey = z.infer<typeof signedPrekeySchema>;

export const oneTimePrekeySchema = z.object({
  id: keyIdSchema,
  /** X25519-Public-Key (32 Byte) */
  publicKey: base64UrlSchema,
});
export type OneTimePrekey = z.infer<typeof oneTimePrekeySchema>;

/** Ein Client lädt beim Login/Start seinen Schlüsselbund hoch. */
export const deviceKeyUploadSchema = z.object({
  /** X25519-Identity-Key für DH (32 Byte) */
  identityDhPublicKey: base64UrlSchema,
  /** Ed25519-Identity-Key für Signaturen (32 Byte) */
  identitySigningPublicKey: base64UrlSchema,
  /** Signal-artige Registration-ID (beliebiger 31-Bit-Wert pro Gerät). */
  registrationId: z.number().int().min(0).max(2_147_483_647),
  signedPrekey: signedPrekeySchema,
  /** Frischer Pool; der Server bewahrt höchstens 100 unverbrauchte auf. */
  oneTimePrekeys: z.array(oneTimePrekeySchema).max(200),
});
export type DeviceKeyUpload = z.infer<typeof deviceKeyUploadSchema>;

export const keyUploadResponseSchema = z.object({
  storedOneTimePrekeys: z.number().int().min(0),
  availableOneTimePrekeys: z.number().int().min(0),
  identityFingerprint: z.string(),
});
export type KeyUploadResponse = z.infer<typeof keyUploadResponseSchema>;

/** Vollständiger Prekey-Bundle eines Ziel-Geräts (für X3DH). */
export const prekeyBundleSchema = z.object({
  userId: uuidSchema,
  deviceId: uuidSchema,
  registrationId: z.number().int(),
  identityDhPublicKey: base64UrlSchema,
  identitySigningPublicKey: base64UrlSchema,
  signedPrekey: signedPrekeySchema,
  /** null, wenn der Vorrat erschöpft ist (X3DH funktioniert dann ohne OPK). */
  oneTimePrekey: oneTimePrekeySchema.nullable(),
});
export type PrekeyBundle = z.infer<typeof prekeyBundleSchema>;

export const claimPrekeysRequestSchema = z.object({
  userId: uuidSchema,
  deviceIds: z.array(uuidSchema).min(1).max(50),
});
export type ClaimPrekeysRequest = z.infer<typeof claimPrekeysRequestSchema>;

export const claimPrekeysResponseSchema = z.object({
  bundles: z.array(prekeyBundleSchema),
});
export type ClaimPrekeysResponse = z.infer<typeof claimPrekeysResponseSchema>;

/** Geräteverzeichnis eines Nutzers (für Multi-Device-Verschlüsselung). */
export const userDevicesResponseSchema = z.object({
  devices: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      platform: devicePlatformSchema,
      createdAt: isoTimestampSchema,
      lastSeenAt: isoTimestampSchema.nullable(),
      hasKeys: z.boolean(),
    }),
  ),
});
export type UserDevicesResponse = z.infer<typeof userDevicesResponseSchema>;
