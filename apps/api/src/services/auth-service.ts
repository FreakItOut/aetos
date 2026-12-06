import { eq } from 'drizzle-orm';
import {
  ErrorCodes,
  type DevicePlatform,
  type LoginRequest,
  type RegisterRequest,
  type TotpVerifyRequest,
} from '@nexus/protocol';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { users, type UserRow } from '../db/schema';
import { ApiError, isUniqueViolation } from '../lib/errors';
import { TTL, RedisKeys } from '../lib/channels';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../lib/passwords';
import { generateOpaqueToken } from '../lib/tokens';
import type { RequestMeta } from '../lib/request-meta';
import type { RedisClient } from '../redis';
import type { AuditService } from './audit-service';
import type { NewDeviceLogin } from './device-notifier';
import type { SessionCreation, SessionService } from './session-service';
import type { SettingsService } from './settings-service';
import type { TotpService } from './totp-service';

export type LoginOutcome =
  | { status: 'ok'; creation: SessionCreation; user: UserRow }
  | { status: 'mfa_required'; mfaToken: string; expiresAt: string };

interface MfaTicketPayload {
  userId: string;
  deviceName: string | null;
  devicePlatform: string;
  deviceInstallId: string | null;
  userAgent: string | null;
  ip: string | null;
}

export class AuthService {
  #dummyHash: Promise<string> | null = null;

  constructor(
    private readonly deps: {
      db: Db;
      redis: RedisClient;
      config: AppConfig;
      sessions: SessionService;
      settings: SettingsService;
      totp: TotpService;
      audit: AuditService;
      /** Meldet neue Geräte an die übrigen Sitzungen (WS + optional Push). */
      deviceNotifier: { announceNewLogin(login: NewDeviceLogin): Promise<void> };
    },
  ) {}

  async register(
    input: RegisterRequest,
    meta: RequestMeta,
  ): Promise<{ creation: SessionCreation; user: UserRow }> {
    if (!(await this.deps.settings.getRegistrationOpen())) {
      throw new ApiError(
        ErrorCodes.REGISTRATION_CLOSED,
        403,
        'Die Registrierung ist derzeit geschlossen.',
      );
    }
    if (input.password) {
      const policy = checkPasswordPolicy(input.password, {
        handle: input.handle,
        displayName: input.displayName,
      });
      if (!policy.ok) {
        throw new ApiError(
          ErrorCodes.WEAK_PASSWORD,
          400,
          policy.reason ?? 'Passwort erfüllt die Richtlinien nicht.',
        );
      }
    }

    const passwordHash = input.password
      ? await hashPassword(input.password, {
          memoryKib: this.deps.config.argon2.memoryKib,
          timeCost: this.deps.config.argon2.timeCost,
          parallelism: this.deps.config.argon2.parallelism,
        })
      : null;

    let created: UserRow | undefined;
    try {
      [created] = await this.deps.db
        .insert(users)
        .values({
          handle: input.handle,
          displayName: input.displayName,
          email: input.email ?? null,
          passwordHash,
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw ApiError.conflict('Handle oder E-Mail ist bereits vergeben.');
      }
      throw error;
    }
    if (!created) throw ApiError.internal('Registrierung fehlgeschlagen.');

    await this.deps.audit.record({
      action: 'user.register',
      actorUserId: created.id,
      target: created.handle,
      ip: meta.ip,
      meta: { passkeyOnly: passwordHash === null },
    });

    const creation = await this.deps.sessions.create(created.id, meta);
    await this.#announceNewDevice(created.id, creation, meta);
    return { creation, user: created };
  }

  async login(input: LoginRequest, meta: RequestMeta): Promise<LoginOutcome> {
    const [user] = await this.deps.db
      .select()
      .from(users)
      .where(eq(users.handle, input.handle))
      .limit(1);

    if (!user || user.isDeleted || !user.passwordHash) {
      await this.#timingEqualizer();
      await this.deps.audit.record({
        action: 'user.login_failed',
        target: input.handle,
        ip: meta.ip,
        meta: { reason: 'unknown_or_passwordless' },
      });
      throw new ApiError(ErrorCodes.INVALID_CREDENTIALS, 401, 'Handle oder Passwort ist falsch.');
    }

    const passwordOk = await verifyPassword(user.passwordHash, input.password);
    if (!passwordOk) {
      await this.deps.audit.record({
        action: 'user.login_failed',
        actorUserId: user.id,
        target: user.handle,
        ip: meta.ip,
      });
      throw new ApiError(ErrorCodes.INVALID_CREDENTIALS, 401, 'Handle oder Passwort ist falsch.');
    }

    if (user.isDisabled) {
      await this.deps.audit.record({
        action: 'user.login_failed',
        actorUserId: user.id,
        target: user.handle,
        ip: meta.ip,
        meta: { reason: 'account_disabled' },
      });
      throw new ApiError(ErrorCodes.ACCOUNT_DISABLED, 403, 'Dieses Konto wurde deaktiviert.');
    }

    if (user.totpEnabled) {
      const mfaToken = generateOpaqueToken(32);
      const payload: MfaTicketPayload = {
        userId: user.id,
        deviceName: meta.deviceName,
        devicePlatform: meta.devicePlatform,
        deviceInstallId: meta.deviceInstallId,
        userAgent: meta.userAgent,
        ip: meta.ip,
      };
      await this.deps.redis.set(
        RedisKeys.mfaTicket(mfaToken),
        JSON.stringify(payload),
        'EX',
        TTL.mfaTicketSeconds,
      );
      await this.deps.audit.record({
        action: 'user.mfa_required',
        actorUserId: user.id,
        ip: meta.ip,
      });
      return {
        status: 'mfa_required',
        mfaToken,
        expiresAt: new Date(Date.now() + TTL.mfaTicketSeconds * 1000).toISOString(),
      };
    }

    const creation = await this.deps.sessions.create(user.id, meta);
    await this.deps.audit.record({
      action: 'user.login',
      actorUserId: user.id,
      ip: meta.ip,
      meta: { deviceId: creation.device?.id ?? null },
    });
    await this.#announceNewDevice(user.id, creation, meta);
    return { status: 'ok', creation, user };
  }

  async verifyMfa(
    input: TotpVerifyRequest,
    meta: RequestMeta,
  ): Promise<{ creation: SessionCreation; user: UserRow }> {
    const key = RedisKeys.mfaTicket(input.mfaToken);
    const raw = await this.deps.redis.getdel(key);
    if (!raw) {
      throw new ApiError(
        ErrorCodes.MFA_INVALID,
        401,
        'MFA-Anfrage abgelaufen oder ungültig. Bitte erneut anmelden.',
      );
    }
    let payload: MfaTicketPayload;
    try {
      payload = JSON.parse(raw) as MfaTicketPayload;
    } catch {
      throw ApiError.internal('MFA-Ticket beschädigt.');
    }

    const [user] = await this.deps.db
      .select()
      .from(users)
      .where(eq(users.id, payload.userId))
      .limit(1);
    if (!user || user.isDeleted) throw ApiError.unauthorized('Konto nicht verfügbar.');
    if (user.isDisabled) {
      throw new ApiError(ErrorCodes.ACCOUNT_DISABLED, 403, 'Dieses Konto wurde deaktiviert.');
    }

    const result = await this.deps.totp.verify(user, input.code);
    if (!result) {
      await this.deps.audit.record({
        action: 'user.mfa_failed',
        actorUserId: user.id,
        ip: meta.ip,
      });
      throw new ApiError(ErrorCodes.MFA_INVALID, 401, 'Code ist ungültig.');
    }

    await this.deps.audit.record({
      action: 'user.mfa_verified',
      actorUserId: user.id,
      ip: meta.ip,
      meta: { method: result },
    });

    const creation = await this.deps.sessions.create(user.id, {
      ip: payload.ip ?? meta.ip,
      userAgent: payload.userAgent ?? meta.userAgent,
      deviceName: payload.deviceName,
      devicePlatform:
        (payload.devicePlatform as RequestMeta['devicePlatform']) ?? meta.devicePlatform,
      deviceInstallId: payload.deviceInstallId ?? meta.deviceInstallId,
    });
    await this.#announceNewDevice(user.id, creation, meta);
    return { creation, user };
  }

  /**
   * Sicherheits-Hinweis bei Login von einem neuen Gerät: Audit + `device.new`
   * an die übrigen Sitzungen. Nur Meldung, keine Blockade. Der Notifier fängt
   * Fehler selbst ab, damit der Login nicht scheitert.
   */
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

  /** Gleicht Antwortzeiten für unbekannte Handles an (kein User-Enumeration-Timing). */
  async #timingEqualizer(): Promise<void> {
    this.#dummyHash ??= hashPassword(generateOpaqueToken(24), {
      memoryKib: this.deps.config.argon2.memoryKib,
      timeCost: this.deps.config.argon2.timeCost,
      parallelism: this.deps.config.argon2.parallelism,
    });
    const dummy = await this.#dummyHash;
    await verifyPassword(dummy, 'timing-equalizer');
  }
}
