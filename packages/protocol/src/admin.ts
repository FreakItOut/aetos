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

/** Grenzen für `GET /admin/audit`. */
export const ADMIN_AUDIT_DEFAULT_LIMIT = 50;
export const ADMIN_AUDIT_MAX_LIMIT = 200;

/**
 * Aktionsfilter: exakter Treffer (`user.login`) oder Präfix mit genau einem
 * abschließenden `*` (`session.*`). Mittige/mehrfache Sterne sind ungültig.
 */
export const adminAuditActionFilterSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[A-Za-z0-9._:-]+\*?$/,
    'Aktion muss ein exakter Wert oder ein Präfix mit abschließendem * sein.',
  );
export type AdminAuditActionFilter = z.infer<typeof adminAuditActionFilterSchema>;

/**
 * Filter für `GET /admin/audit`. Neueste zuerst; `before` ist die exklusive
 * Obergrenze der Audit-ID (Keyset-Pagination).
 */
export const adminAuditQuerySchema = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ADMIN_AUDIT_MAX_LIMIT)
      .default(ADMIN_AUDIT_DEFAULT_LIMIT),
    /** Audit-ID; nur Einträge mit kleinerer ID werden geliefert. */
    before: z.coerce.number().int().min(1).optional(),
    action: adminAuditActionFilterSchema.optional(),
    actorUserId: uuidSchema.optional(),
    /** Teilstring, case-insensitive (ILIKE). */
    target: z.string().trim().min(1).max(256).optional(),
    from: isoTimestampSchema.optional(),
    to: isoTimestampSchema.optional(),
  })
  .refine(
    (value) =>
      value.from === undefined ||
      value.to === undefined ||
      Date.parse(value.from) <= Date.parse(value.to),
    { message: '`from` darf nicht nach `to` liegen.', path: ['from'] },
  );
export type AdminAuditQuery = z.infer<typeof adminAuditQuerySchema>;

/** Ein Audit-Eintrag inklusive aufgelöstem Handle des Akteurs (falls vorhanden). */
export const adminAuditEntrySchema = z.object({
  id: z.number().int().positive(),
  action: z.string(),
  actorUserId: uuidSchema.nullable(),
  /** Handle aus `users`; null, wenn kein Akteur gespeichert oder kein Nutzer (mehr) existiert. */
  actorHandle: z.string().nullable(),
  target: z.string().nullable(),
  ip: z.string().nullable(),
  /** Gespeicherte Rohdaten; der Server filtert/interpretiert sie nicht. */
  meta: z.record(z.string(), z.unknown()).nullable(),
  createdAt: isoTimestampSchema,
});
export type AdminAuditEntry = z.infer<typeof adminAuditEntrySchema>;

export const adminAuditResponseSchema = z.object({
  entries: z.array(adminAuditEntrySchema),
  /** ID des letzten Eintrags, wenn weitere (ältere) Einträge existieren können. */
  nextBefore: z.number().int().positive().nullable(),
});
export type AdminAuditResponse = z.infer<typeof adminAuditResponseSchema>;
