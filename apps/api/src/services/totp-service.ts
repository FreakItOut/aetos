import QRCode from 'qrcode';
import { and, eq, isNull } from 'drizzle-orm';
import { ErrorCodes, type TotpSetupResponse } from '@nexus/protocol';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import { totpRecoveryCodes, users, type UserRow } from '../db/schema';
import { ApiError } from '../lib/errors';
import { hashSecret, verifySecret } from '../lib/passwords';
import {
  generateRecoveryCodes,
  looksLikeRecoveryCode,
  normalizeRecoveryCode,
} from '../lib/recovery';
import { decryptSecret, encryptSecret } from '../lib/secretbox';
import { generateTotpSecret, otpauthUrl, verifyTotp } from '../lib/totp';
import type { AuditService } from './audit-service';

export type TotpVerifyResult = 'totp' | 'recovery_code' | null;

export class TotpService {
  constructor(
    private readonly deps: {
      db: Db;
      config: AppConfig;
      audit: AuditService;
    },
  ) {}

  /** Erzeugt ein neues Secret (noch nicht aktiviert) und liefert QR-Daten. */
  async setup(user: UserRow): Promise<TotpSetupResponse> {
    if (user.totpEnabled) {
      throw new ApiError(ErrorCodes.MFA_ALREADY_ENABLED, 409, 'TOTP ist bereits aktiviert.');
    }
    const secret = generateTotpSecret();
    const encrypted = encryptSecret(secret, this.deps.config.secretsEncryptionKey, user.id);
    await this.deps.db.update(users).set({ totpSecretEnc: encrypted }).where(eq(users.id, user.id));
    await this.deps.audit.record({ action: 'totp.setup_started', actorUserId: user.id });

    const url = otpauthUrl({
      secret,
      account: user.handle,
      issuer: this.deps.config.webauthn.rpName,
    });
    const qrDataUrl = await QRCode.toDataURL(url, {
      margin: 1,
      width: 256,
      color: { dark: '#e5e7eb', light: '#0b0f14' },
    });
    return { secret, otpauthUrl: url, qrDataUrl };
  }

  /** Aktiviert TOTP nach Code-Prüfung und liefert die neuen Recovery-Codes. */
  async enable(user: UserRow, code: string): Promise<string[]> {
    if (user.totpEnabled) {
      throw new ApiError(ErrorCodes.MFA_ALREADY_ENABLED, 409, 'TOTP ist bereits aktiviert.');
    }
    if (!user.totpSecretEnc) {
      throw new ApiError(ErrorCodes.MFA_NOT_ENABLED, 409, 'Zuerst /auth/totp/setup aufrufen.');
    }
    const secret = decryptSecret(
      Buffer.from(user.totpSecretEnc),
      this.deps.config.secretsEncryptionKey,
      user.id,
    );
    if (!verifyTotp(secret, code, { window: 1 })) {
      throw new ApiError(ErrorCodes.MFA_INVALID, 400, 'Code ist ungültig.');
    }

    const codes = generateRecoveryCodes();
    // Bewusst günstigere Argon2id-Parameter als bei Passwörtern: Die Codes
    // haben ~40 Bit Entropie und werden inline während des Logins geprüft.
    // Sequenziell hashen (nicht Promise.all): vermeidet eine Lastspitze von
    // 10 × 19 MiB gleichzeitig (Argon2-Speicherpools pro Thread).
    const hashes: string[] = [];
    for (const value of codes) {
      hashes.push(await hashSecret(value));
    }

    await this.deps.db.transaction(async (tx) => {
      await tx.delete(totpRecoveryCodes).where(eq(totpRecoveryCodes.userId, user.id));
      await tx
        .insert(totpRecoveryCodes)
        .values(hashes.map((codeHash) => ({ userId: user.id, codeHash })));
      await tx.update(users).set({ totpEnabled: true }).where(eq(users.id, user.id));
    });

    await this.deps.audit.record({
      action: 'totp.enabled',
      actorUserId: user.id,
      meta: { recoveryCodeCount: codes.length },
    });
    return codes;
  }

  async disable(user: UserRow, code: string): Promise<void> {
    if (!user.totpEnabled) {
      throw new ApiError(ErrorCodes.MFA_NOT_ENABLED, 409, 'TOTP ist nicht aktiviert.');
    }
    const result = await this.verify(user, code);
    if (!result) throw new ApiError(ErrorCodes.MFA_INVALID, 400, 'Code ist ungültig.');

    await this.deps.db.transaction(async (tx) => {
      await tx.delete(totpRecoveryCodes).where(eq(totpRecoveryCodes.userId, user.id));
      await tx
        .update(users)
        .set({ totpEnabled: false, totpSecretEnc: null })
        .where(eq(users.id, user.id));
    });
    await this.deps.audit.record({ action: 'totp.disabled', actorUserId: user.id });
  }

  /**
   * Prüft einen TOTP-Code oder einen unverbrauchten Recovery-Code
   * (Recovery-Codes werden beim Erfolg atomar als verbraucht markiert).
   */
  async verify(user: UserRow, code: string): Promise<TotpVerifyResult> {
    const trimmed = code.trim();
    if (!user.totpEnabled || !user.totpSecretEnc) return null;

    if (!looksLikeRecoveryCode(trimmed)) {
      const secret = decryptSecret(
        Buffer.from(user.totpSecretEnc),
        this.deps.config.secretsEncryptionKey,
        user.id,
      );
      return verifyTotp(secret, trimmed, { window: 1 }) ? 'totp' : null;
    }

    const normalized = normalizeRecoveryCode(trimmed);
    const rows = await this.deps.db
      .select({ id: totpRecoveryCodes.id, codeHash: totpRecoveryCodes.codeHash })
      .from(totpRecoveryCodes)
      .where(and(eq(totpRecoveryCodes.userId, user.id), isNull(totpRecoveryCodes.usedAt)));
    for (const row of rows) {
      if (await verifySecret(row.codeHash, normalized)) {
        const updated = await this.deps.db
          .update(totpRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(and(eq(totpRecoveryCodes.id, row.id), isNull(totpRecoveryCodes.usedAt)))
          .returning({ id: totpRecoveryCodes.id });
        if (updated.length === 1) {
          await this.deps.audit.record({
            action: 'totp.recovery_code_used',
            actorUserId: user.id,
            meta: { remaining: rows.length - 1 },
          });
          return 'recovery_code';
        }
      }
    }
    return null;
  }
}
