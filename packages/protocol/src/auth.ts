import { z } from 'zod';
import { deviceSchema, publicUserSchema, uuidSchema } from './common';

export const handleSchema = z
  .string()
  .trim()
  .min(3, 'Handle muss mindestens 3 Zeichen haben.')
  .max(32, 'Handle darf höchstens 32 Zeichen haben.')
  .regex(
    /^[a-z][a-z0-9._-]*[a-z0-9]$/i,
    'Handle: Buchstaben, Zahlen, Punkt, Unterstrich, Bindestrich; muss mit Buchstabe beginnen und alphanumerisch enden.',
  )
  .transform((v) => v.toLowerCase());

export const passwordSchema = z
  .string()
  .min(10, 'Passwort muss mindestens 10 Zeichen haben.')
  .max(512, 'Passwort darf höchstens 512 Zeichen haben.');

export const registerRequestSchema = z.object({
  handle: handleSchema,
  displayName: z.string().trim().min(1).max(64),
  email: z.string().email().max(254).optional(),
  /** Weglassen = passwortlose Registrierung; Passkey wird danach angelegt. */
  password: passwordSchema.optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  handle: handleSchema,
  password: z.string().min(1).max(512),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const accessTokenSchema = z.object({
  token: z.string(),
  expiresAt: z.string().datetime({ offset: true }),
});
export type AccessToken = z.infer<typeof accessTokenSchema>;

export const sessionBundleSchema = z.object({
  status: z.literal('ok'),
  accessToken: accessTokenSchema,
  user: publicUserSchema,
  /** null, solange die Session keinem Gerät zugeordnet werden konnte */
  device: deviceSchema.nullable(),
  /** true, wenn ein per Passkey angemeldetes Gerät noch unverifiziert ist (E2EE, Phase 2). */
  deviceVerified: z.boolean(),
});
export type SessionBundle = z.infer<typeof sessionBundleSchema>;

export const mfaRequiredSchema = z.object({
  status: z.literal('mfa_required'),
  mfaToken: z.string(),
  methods: z.array(z.enum(['totp', 'recovery_code'])),
  expiresAt: z.string().datetime({ offset: true }),
});
export type MfaRequired = z.infer<typeof mfaRequiredSchema>;

export const loginResponseSchema = z.discriminatedUnion('status', [
  sessionBundleSchema,
  mfaRequiredSchema,
]);
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export const totpVerifyRequestSchema = z.object({
  mfaToken: z.string().min(16).max(512),
  code: z.string().trim().min(6).max(32),
});
export type TotpVerifyRequest = z.infer<typeof totpVerifyRequestSchema>;

export const totpSetupResponseSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
  qrDataUrl: z.string(),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponseSchema>;

export const totpEnableRequestSchema = z.object({
  code: z.string().trim().min(6).max(8),
});
export type TotpEnableRequest = z.infer<typeof totpEnableRequestSchema>;

export const totpEnableResponseSchema = z.object({
  enabled: z.literal(true),
  recoveryCodes: z.array(z.string()),
});
export type TotpEnableResponse = z.infer<typeof totpEnableResponseSchema>;

export const totpDisableRequestSchema = z.object({
  code: z.string().trim().min(6).max(32),
});

export const sessionInfoSchema = z.object({
  id: uuidSchema,
  deviceId: uuidSchema.nullable(),
  deviceName: z.string().nullable(),
  platform: z.string().nullable(),
  userAgent: z.string().nullable(),
  createdAt: z.string().datetime({ offset: true }),
  lastUsedAt: z.string().datetime({ offset: true }).nullable(),
  expiresAt: z.string().datetime({ offset: true }),
  current: z.boolean(),
});
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

/** Antwort von `POST /api/v1/auth/sessions/revoke-others`. */
export const revokeOtherSessionsResponseSchema = z.object({
  /** Anzahl der tatsächlich widerrufenen Sitzungen (ohne die aktuelle). */
  revoked: z.number().int().min(0),
});
export type RevokeOtherSessionsResponse = z.infer<typeof revokeOtherSessionsResponseSchema>;

export const myProfileSchema = z.object({
  user: publicUserSchema,
  email: z.string().email().nullable(),
  totpEnabled: z.boolean(),
  passkeyCount: z.number().int().min(0),
});
export type MyProfile = z.infer<typeof myProfileSchema>;

export const passkeySummarySchema = z.object({
  id: uuidSchema,
  name: z.string().nullable(),
  createdAt: z.string().datetime({ offset: true }),
  lastUsedAt: z.string().datetime({ offset: true }).nullable(),
});
export type PasskeySummary = z.infer<typeof passkeySummarySchema>;
