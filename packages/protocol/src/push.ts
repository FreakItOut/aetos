import { z } from 'zod';

/**
 * Web-Push-Registrierung.
 *
 * Clients holen den VAPID-Public-Key, abonnieren beim Browser-Push-Dienst und
 * melden das Abonnement hier an. Fehlt die Serverkonfiguration (kein
 * `web-push`/VAPID), antworten die Endpunkte mit 503 — der Rest der API bleibt
 * unberührt.
 */

export const pushPublicKeyResponseSchema = z.object({
  publicKey: z.string().min(1),
});
export type PushPublicKeyResponse = z.infer<typeof pushPublicKeyResponseSchema>;

export const pushSubscriptionKeysSchema = z.object({
  p256dh: z.string().min(1).max(512),
  auth: z.string().min(1).max(256),
});

export const pushSubscribeRequestSchema = z.object({
  endpoint: z.string().url().max(2048),
  keys: pushSubscriptionKeysSchema,
  userAgent: z.string().trim().max(512).optional(),
});
export type PushSubscribeRequest = z.infer<typeof pushSubscribeRequestSchema>;

export const pushUnsubscribeRequestSchema = z.object({
  endpoint: z.string().url().max(2048),
});
export type PushUnsubscribeRequest = z.infer<typeof pushUnsubscribeRequestSchema>;

export const pushSubscribeResponseSchema = z.object({
  ok: z.literal(true),
});
export type PushSubscribeResponse = z.infer<typeof pushSubscribeResponseSchema>;
