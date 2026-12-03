import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { appSettings, type AppSettingRow } from '../db/schema';

export const REGISTRATION_OPEN_KEY = 'registrationOpen';

/**
 * Serverweite Einstellungen. Fehlt oder korrupt ist ein Schlüssel, gilt der
 * sichere Default (Registrierung geschlossen); die Migration seedet `true`.
 */
export class SettingsService {
  constructor(
    private readonly deps: {
      db: Db;
      log?: { warn: (obj: unknown, msg?: string) => void };
    },
  ) {}

  async getRegistrationOpen(): Promise<boolean> {
    const [row] = await this.deps.db
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, REGISTRATION_OPEN_KEY))
      .limit(1);
    if (!row) {
      this.deps.log?.warn(
        { key: REGISTRATION_OPEN_KEY },
        'registrierungseinstellung fehlt — Registrierung bleibt geschlossen',
      );
      return false;
    }
    if (typeof row.value !== 'boolean') {
      this.deps.log?.warn(
        { key: REGISTRATION_OPEN_KEY, valueType: typeof row.value },
        'registrierungseinstellung ist korrupt — Registrierung bleibt geschlossen',
      );
      return false;
    }
    return registrationOpenFromValue(row.value);
  }

  async setRegistrationOpen(value: boolean): Promise<boolean> {
    const now = new Date();
    await this.deps.db
      .insert(appSettings)
      .values({ key: REGISTRATION_OPEN_KEY, value, updatedAt: now })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: now },
      });
    return value;
  }
}

/** Fehlende/ungültige Werte fallen fail-closed auf „geschlossen“ zurück. */
export function registrationOpenFromSetting(row: AppSettingRow | undefined): boolean {
  return row !== undefined && registrationOpenFromValue(row.value);
}

/** Für Unit-Tests ohne DB: nur explizites `true` öffnet die Registrierung. */
export function registrationOpenFromValue(value: unknown): boolean {
  return value === true;
}
