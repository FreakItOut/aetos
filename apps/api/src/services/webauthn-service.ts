import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { ErrorCodes, type DevicePlatform, type PasskeySummary } from '@nexus/protocol';
import { isoBase64URL } from '@simplewebauthn/server/helpers';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { users, webauthnCredentials, type UserRow, type WebauthnCredentialRow } from '../db/schema';
import { TTL, RedisKeys } from '../lib/channels';
import { ApiError, isUniqueViolation } from '../lib/errors';
import type { RequestMeta } from '../lib/request-meta';
import type { RedisClient } from '../redis';
import type { AuditService } from './audit-service';
import type { NewDeviceLogin } from './device-notifier';
import type { SessionCreation, SessionService } from './session-service';

/** Struktur, die @simplewebauthn/server für gespeicherte Credentials erwartet. */
type WebAuthnCredential = Parameters<typeof verifyAuthenticationResponse>[0]['credential'];

interface LoginChallengePayload {
  challenge: string;
  handle: string | null;
}

export class WebauthnService {
  constructor(
    private readonly deps: {
      db: Db;
      redis: RedisClient;
      config: AppConfig;
      sessions: SessionService;
      audit: AuditService;
      /** Meldet neue Geräte an die übrigen Sitzungen (WS + optional Push). */
      deviceNotifier: { announceNewLogin(login: NewDeviceLogin): Promise<void> };
    },
  ) {}

  // ── Registrierung ────────────────────────────────────────────────────

  async startRegistration(user: UserRow): Promise<unknown> {
    const existing = await this.deps.db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, user.id));

    const options = await generateRegistrationOptions({
      rpName: this.deps.config.webauthn.rpName,
      rpID: this.deps.config.webauthn.rpId,
      userID: new TextEncoder().encode(user.id),
      userName: user.handle,
      userDisplayName: user.displayName,
      attestationType: 'none',
      excludeCredentials: existing.map((credential) => ({
        id: isoBase64URL.fromBuffer(Buffer.from(credential.credentialId)),
        ...(credential.transports ? { transports: credential.transports } : {}),
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'preferred',
      },
    });

    await this.deps.redis.set(
      RedisKeys.webauthnRegistrationChallenge(user.id),
      options.challenge,
      'EX',
      TTL.webauthnChallengeSeconds,
    );
    return options;
  }

  async finishRegistration(
    user: UserRow,
    response: unknown,
    name: string | undefined,
  ): Promise<PasskeySummary> {
    const key = RedisKeys.webauthnRegistrationChallenge(user.id);
    const expectedChallenge = await this.deps.redis.getdel(key);
    if (!expectedChallenge) {
      throw new ApiError(
        ErrorCodes.PASSKEY_ERROR,
        400,
        'Registrierung abgelaufen oder nicht gestartet.',
      );
    }

    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response: response as RegistrationResponseJSON,
        expectedChallenge,
        expectedOrigin: this.deps.config.webauthn.origins,
        expectedRPID: this.deps.config.webauthn.rpId,
        requireUserVerification: false,
      });
    } catch {
      throw new ApiError(ErrorCodes.PASSKEY_ERROR, 400, 'Passkey konnte nicht überprüft werden.');
    }
    if (!verification.verified) {
      throw new ApiError(ErrorCodes.PASSKEY_ERROR, 400, 'Passkey-Verifizierung fehlgeschlagen.');
    }

    const { credential, aaguid, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;
    const credentialId = Buffer.from(isoBase64URL.toBuffer(credential.id));

    let created: WebauthnCredentialRow | undefined;
    try {
      [created] = await this.deps.db
        .insert(webauthnCredentials)
        .values({
          userId: user.id,
          credentialId,
          publicKey: Buffer.from(credential.publicKey),
          signCount: credential.counter,
          transports: credential.transports ? [...credential.transports] : null,
          aaguid,
          name: name ?? null,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ApiError.conflict('Dieser Passkey ist bereits registriert.');
      }
      throw error;
    }
    if (!created) throw ApiError.internal('Passkey konnte nicht gespeichert werden.');

    await this.deps.audit.record({
      action: 'passkey.added',
      actorUserId: user.id,
      target: created.id,
      meta: { credentialDeviceType, credentialBackedUp },
    });

    return {
      id: created.id,
      name: created.name,
      createdAt: created.createdAt.toISOString(),
      lastUsedAt: created.lastUsedAt?.toISOString() ?? null,
    };
  }

  // ── Anmeldung ────────────────────────────────────────────────────────

  async startLogin(handle: string | null): Promise<{ challengeId: string; options: unknown }> {
    let allowCredentials: { id: string; transports?: string[] }[] = [];
    let resolvedHandle: string | null = null;

    if (handle) {
      const [user] = await this.deps.db
        .select()
        .from(users)
        .where(
          and(eq(users.handle, handle), eq(users.isDeleted, false), eq(users.isDisabled, false)),
        )
        .limit(1);
      if (user) {
        resolvedHandle = user.handle;
        const credentials = await this.deps.db
          .select()
          .from(webauthnCredentials)
          .where(eq(webauthnCredentials.userId, user.id));
        allowCredentials = credentials.map((credential) => ({
          id: isoBase64URL.fromBuffer(Buffer.from(credential.credentialId)),
          ...(credential.transports ? { transports: credential.transports } : {}),
        }));
      }
    }

    const options = await generateAuthenticationOptions({
      rpID: this.deps.config.webauthn.rpId,
      ...(allowCredentials.length > 0
        ? {
            allowCredentials: allowCredentials.map((credential) => ({
              id: credential.id,
              ...(credential.transports ? { transports: credential.transports as never } : {}),
            })),
          }
        : {}),
      userVerification: 'preferred',
    });

    const challengeId = randomUUID();
    const payload: LoginChallengePayload = {
      challenge: options.challenge,
      handle: resolvedHandle,
    };
    await this.deps.redis.set(
      RedisKeys.webauthnLoginChallenge(challengeId),
      JSON.stringify(payload),
      'EX',
      TTL.webauthnChallengeSeconds,
    );
    return { challengeId, options };
  }

  async finishLogin(
    challengeId: string,
    response: unknown,
    meta: RequestMeta,
  ): Promise<{ creation: SessionCreation; user: UserRow }> {
    const raw = await this.deps.redis.getdel(RedisKeys.webauthnLoginChallenge(challengeId));
    if (!raw) {
      throw new ApiError(
        ErrorCodes.PASSKEY_ERROR,
        400,
        'Anmeldung abgelaufen. Bitte erneut versuchen.',
      );
    }
    let payload: LoginChallengePayload;
    try {
      payload = JSON.parse(raw) as LoginChallengePayload;
    } catch {
      throw ApiError.internal('Passkey-Challenge beschädigt.');
    }

    const assertion = response as AuthenticationResponseJSON;
    const credentialIdBuffer = Buffer.from(isoBase64URL.toBuffer(assertion.id));

    const [stored] = await this.deps.db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.credentialId, credentialIdBuffer))
      .limit(1);
    if (!stored) {
      throw new ApiError(ErrorCodes.PASSKEY_UNKNOWN, 401, 'Dieser Passkey ist nicht registriert.');
    }

    const [user] = await this.deps.db
      .select()
      .from(users)
      .where(and(eq(users.id, stored.userId), eq(users.isDeleted, false)))
      .limit(1);
    if (!user) throw ApiError.unauthorized('Konto nicht verfügbar.');
    if (user.isDisabled) {
      throw new ApiError(ErrorCodes.ACCOUNT_DISABLED, 403, 'Dieses Konto wurde deaktiviert.');
    }

    const credential: WebAuthnCredential = {
      id: isoBase64URL.fromBuffer(Buffer.from(stored.credentialId)),
      publicKey: new Uint8Array(stored.publicKey),
      counter: stored.signCount,
      ...(stored.transports ? { transports: stored.transports as never } : {}),
    };

    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response: assertion,
        expectedChallenge: payload.challenge,
        expectedOrigin: this.deps.config.webauthn.origins,
        expectedRPID: this.deps.config.webauthn.rpId,
        credential,
        requireUserVerification: false,
      });
    } catch {
      throw new ApiError(ErrorCodes.PASSKEY_ERROR, 401, 'Passkey-Prüfung fehlgeschlagen.');
    }
    if (!verification.verified) {
      throw new ApiError(ErrorCodes.PASSKEY_ERROR, 401, 'Passkey-Prüfung fehlgeschlagen.');
    }

    await this.deps.db
      .update(webauthnCredentials)
      .set({ signCount: verification.authenticationInfo.newCounter, lastUsedAt: new Date() })
      .where(eq(webauthnCredentials.id, stored.id));

    await this.deps.audit.record({
      action: 'passkey.login',
      actorUserId: user.id,
      target: stored.id,
      ip: meta.ip,
    });

    const creation = await this.deps.sessions.create(user.id, meta);
    await this.#announceNewDevice(user.id, creation, meta);
    return { creation, user };
  }

  /** Wie im Passwort-Login: neues Gerät nur melden, niemals blockieren. */
  async #announceNewDevice(
    userId: string,
    creation: SessionCreation,
    meta: RequestMeta,
  ): Promise<void> {
    const device = creation.device;
    if (!creation.newDeviceLogin || !device) return;

    await this.deps.audit.record({
      action: 'device.new_login',
      actorUserId: userId,
      target: device.id,
      ip: meta.ip,
      meta: { name: device.name, platform: device.platform },
    });

    await this.deps.deviceNotifier.announceNewLogin({
      userId,
      deviceId: device.id,
      name: device.name,
      platform: device.platform as DevicePlatform,
      at: new Date(),
    });
  }

  // ── Verwaltung ───────────────────────────────────────────────────────

  async list(userId: string): Promise<PasskeySummary[]> {
    const rows = await this.deps.db
      .select()
      .from(webauthnCredentials)
      .where(eq(webauthnCredentials.userId, userId));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    }));
  }

  async remove(userId: string, passkeyId: string): Promise<void> {
    const [row] = await this.deps.db
      .select()
      .from(webauthnCredentials)
      .where(and(eq(webauthnCredentials.id, passkeyId), eq(webauthnCredentials.userId, userId)))
      .limit(1);
    if (!row) throw ApiError.notFound('Passkey nicht gefunden.');
    await this.deps.db.delete(webauthnCredentials).where(eq(webauthnCredentials.id, passkeyId));
    await this.deps.audit.record({
      action: 'passkey.removed',
      actorUserId: userId,
      target: passkeyId,
    });
  }
}
