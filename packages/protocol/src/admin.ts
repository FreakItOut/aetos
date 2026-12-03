import { z } from 'zod';
import { isoTimestampSchema, uuidSchema } from './common';
import { handleSchema, passwordSchema } from './auth';

/**
 * Admin-/Händler-API (`/api/v1/admin`). Ausschließlich für den lokalen
 * Control-Panel-Zugriff mit `MANAGER_TOKEN`; kein öffentliches Rollensystem.
 */

export const adminUserSchema = z.object({
  id: uuidSchema,
  handle: z.string(),
  displayName: z.string(),
  isAdmin: z.boolean(),
  isDisabled: z.boolean(),
  createdAt: isoTimestampSchema,
  lastSeenAt: isoTimestampSchema.nullable(),
});
export type AdminUser = z.infer<typeof adminUserSchema>;

export const adminStatsSchema = z.object({
  users: z.number().int().min(0),
  disabledUsers: z.number().int().min(0),
  conversations: z.number().int().min(0),
  messages: z.number().int().min(0),
  activeSessions: z.number().int().min(0),
  /** Summe der abgeschlossenen Anhänge; null, wenn noch keine erfasst sind. */
  storageBytes: z.number().int().min(0).nullable(),
});
export type AdminStats = z.infer<typeof adminStatsSchema>;

export const adminUsersQuerySchema = z.object({
  query: z.string().trim().max(64).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(64).optional(),
});
export type AdminUsersQuery = z.infer<typeof adminUsersQuerySchema>;

export const adminUsersResponseSchema = z.object({
  users: z.array(adminUserSchema),
  nextCursor: z.string().nullable(),
});
export type AdminUsersResponse = z.infer<typeof adminUsersResponseSchema>;

export const adminUserResponseSchema = z.object({ user: adminUserSchema });
export type AdminUserResponse = z.infer<typeof adminUserResponseSchema>;

export const adminCreateUserRequestSchema = z.object({
  handle: handleSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1).max(64).optional(),
  isAdmin: z.boolean().optional(),
});
export type AdminCreateUserRequest = z.infer<typeof adminCreateUserRequestSchema>;

export const adminUpdateUserRequestSchema = z
  .object({
    displayName: z.string().trim().min(1).max(64).optional(),
    isAdmin: z.boolean().optional(),
    isDisabled: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Mindestens ein Feld muss gesetzt sein.',
  });
export type AdminUpdateUserRequest = z.infer<typeof adminUpdateUserRequestSchema>;

export const adminResetPasswordRequestSchema = z.object({
  password: passwordSchema,
  /** true = alle Passkeys des Nutzers zusätzlich löschen. Default false. */
  revokePasskeys: z.boolean().default(false),
});
export type AdminResetPasswordRequest = z.infer<typeof adminResetPasswordRequestSchema>;

export const adminResetPasswordResponseSchema = z.object({
  ok: z.literal(true),
  revokedSessions: z.number().int().min(0),
  revokedPasskeys: z.number().int().min(0),
});
export type AdminResetPasswordResponse = z.infer<typeof adminResetPasswordResponseSchema>;

export const adminRevokeSessionsResponseSchema = z.object({
  revoked: z.number().int().min(0),
});
export type AdminRevokeSessionsResponse = z.infer<typeof adminRevokeSessionsResponseSchema>;

export const adminSettingsSchema = z.object({
  registrationOpen: z.boolean(),
});
export type AdminSettings = z.infer<typeof adminSettingsSchema>;

export const adminUpdateSettingsRequestSchema = z.object({
  registrationOpen: z.boolean(),
});
export type AdminUpdateSettingsRequest = z.infer<typeof adminUpdateSettingsRequestSchema>;
