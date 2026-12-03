import { z } from 'zod';

/** UUID (v4) als String. */
export const uuidSchema = z.string().uuid();

/** ISO-8601-Zeitstempel in UTC. */
export const isoTimestampSchema = z.string().datetime({ offset: true });

export const avatarUrlSchema = z.string().url().nullable();

/**
 * Unpadded base64url — das Transportformat für alle Schlüssel und
 * Ciphertexte (32-B-Key, 64-B-Signatur, Envelopes).
 */
export const base64UrlSchema = z
  .string()
  .min(1)
  .max(1_048_576)
  .regex(/^[A-Za-z0-9_-]+={0,2}$/, 'Erwartet base64url ohne Sonderzeichen.');

/** Öffentlich sichtbares Profil (ohne E-Mail, ohne Schlüsselmaterial). */
export const publicUserSchema = z.object({
  id: uuidSchema,
  handle: z.string(),
  displayName: z.string(),
  avatarUrl: avatarUrlSchema,
  createdAt: isoTimestampSchema,
});
export type PublicUser = z.infer<typeof publicUserSchema>;

/**
 * Gerät = Installation eines Clients (Browser-Profil, Desktop-App, …).
 * Bekommt später (Phase 2) ein eigenes E2EE-Schlüsselpaar.
 */
export const devicePlatformSchema = z.enum([
  'web',
  'windows',
  'macos',
  'linux',
  'ios',
  'android',
  'unknown',
]);
export type DevicePlatform = z.infer<typeof devicePlatformSchema>;

export const deviceSchema = z.object({
  id: uuidSchema,
  name: z.string(),
  platform: devicePlatformSchema,
  createdAt: isoTimestampSchema,
  lastSeenAt: isoTimestampSchema.nullable(),
  revokedAt: isoTimestampSchema.nullable(),
  current: z.boolean(),
});
export type Device = z.infer<typeof deviceSchema>;

/**
 * Geräte-Metadaten senden Clients als HTTP-Header:
 *   X-Nexus-Device-Name: "Firefox auf Laptop"
 *   X-Nexus-Device-Platform: web | windows | macos | linux | ios | android
 *   X-Nexus-Device-Install: stabile Installations-ID (Browser-Profil/App)
 *
 * Die Installations-ID entscheidet über Geräte-Wiederverwendung: gleiche ID →
 * gleiches Gerät, neue ID → neues Gerät, auch bei identischem Name+Plattform.
 * Ohne ID gilt der Legacy-Fallback (Name+Plattform).
 */
export const DEVICE_NAME_HEADER = 'x-nexus-device-name';
export const DEVICE_PLATFORM_HEADER = 'x-nexus-device-platform';
export const DEVICE_INSTALL_HEADER = 'x-nexus-device-install';
