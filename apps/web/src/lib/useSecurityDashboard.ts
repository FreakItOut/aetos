/**
 * Datenquelle des Sicherheits-Dashboards.
 *
 * Der Hook liest ausschließlich vorhandene Quellen zusammen:
 *  - E2EE-Kontext (`status`, `fingerprint`, `e2ee`) → Verschlüsselungszustand,
 *  - `apiClient.devices()` → aktive Geräte, „dieses Gerät", letzter Zugriff,
 *  - `conversationDevices()` je 1:1-Kontakt → Peer-Geräte + Safety Numbers,
 *  - `localStorage`-Metadaten (`securityDashboard.ts`) → Backup-Alter, Rotation,
 *  - `listOutboxEntries()` → wartende Nachrichten,
 *  - `usePreferences()` → Auto-Lock.
 *
 * Es wird nichts geraten: fehlt eine Quelle, meldet die Karte das offen
 * (`null` bzw. `unavailable`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationSummary, Device } from '@nexus/protocol';
import { useE2EE } from '../e2ee/E2EEProvider';
import { apiClient } from './client';
import { listOutboxEntries } from './outbox';
import { usePreferences, type AutoLockMinutes } from './preferences';
import {
  SECURITY_META_CHANGED_EVENT,
  backupAge,
  daysSince,
  noteIdentityFingerprint,
  readIdentityFirstSeen,
  readLastKeyBackup,
  readLastKeyRotation,
  rotationReminderDue,
  type BackupAge,
} from './securityDashboard';
import {
  resolveContactSafetyConfirmation,
  safetyFingerprintKey,
  type SafetyConfirmationState,
} from '../chat/safetyVerification';
import { deviceFingerprintFromKey } from './identityFingerprint';

export interface DeviceOverview {
  total: number;
  active: number;
  current: Device | null;
  /** Jüngster `lastSeenAt` über alle aktiven Geräte (ISO oder null). */
  lastSeenAt: string | null;
  lastSeenDeviceName: string | null;
}

export interface SafetyContactRow {
  conversationId: string;
  title: string;
  /** true, sobald mindestens ein Peer-Gerät eine Safety Number liefert. */
  hasNumbers: boolean;
  state: SafetyConfirmationState['state'];
  confirmedAt: string | null;
}

export interface SecurityOverview {
  loading: boolean;
  /** Konnte mindestens eine Quelle nicht gelesen werden? */
  error: string | null;
  e2ee: {
    status: 'locked' | 'unlocking' | 'ready';
    unlocked: boolean;
    fingerprint: string | null;
    identityFirstSeenAt: string | null;
    identityAgeDays: number | null;
  };
  devices: DeviceOverview;
  safety: {
    /** Geprüfte 1:1-Kontakte (nur DMs). */
    contacts: SafetyContactRow[];
    confirmed: number;
    reset: number;
    unconfirmed: number;
    /** Kontakte mit nummern-fähigen Geräten — Basis der Zählung. */
    checkable: number;
  };
  backup: {
    lastBackupAt: string | null;
    ageDays: number | null;
    age: BackupAge;
    tone: 'success' | 'warning' | 'danger';
  };
  rotation: {
    lastRotatedAt: string | null;
    ageDays: number | null;
    reminderDue: boolean;
    /** true, wenn ein Client-Rotationspfad existiert (Sitzungen widerrufen). */
    supported: boolean;
  };
  outbox: {
    pending: number;
    /** Persistenz nicht lesbar (z. B. gesperrte IndexedDB). */
    unavailable: boolean;
  };
  autoLockMinutes: AutoLockMinutes;
  lockOnHide: boolean;
}

const EMPTY_DEVICES: DeviceOverview = {
  total: 0,
  active: 0,
  current: null,
  lastSeenAt: null,
  lastSeenDeviceName: null,
};

function newestSeen(devices: Device[]): { at: string | null; name: string | null } {
  let at: string | null = null;
  let name: string | null = null;
  for (const device of devices) {
    if (device.revokedAt !== null || device.lastSeenAt === null) continue;
    const parsed = Date.parse(device.lastSeenAt);
    if (!Number.isFinite(parsed)) continue;
    if (at === null || parsed > Date.parse(at)) {
      at = device.lastSeenAt;
      name = device.name;
    }
  }
  return { at, name };
}

function summarizeDevices(devices: Device[]): DeviceOverview {
  const active = devices.filter((device) => device.revokedAt === null);
  const current = devices.find((device) => device.current) ?? null;
  const seen = newestSeen(active);
  return {
    total: devices.length,
    active: active.length,
    current,
    lastSeenAt: seen.at,
    lastSeenDeviceName: seen.name,
  };
}

function contactTitle(conversation: ConversationSummary): string {
  const title = conversation.title?.trim() ?? '';
  if (title !== '') return title;
  const names = conversation.members.map((member) => member.displayName).join(', ');
  return names === '' ? conversation.id : names;
}

async function loadSafetyRows(
  conversations: readonly ConversationSummary[],
  ownFingerprint: string | null,
  e2ee: ReturnType<typeof useE2EE>['e2ee'],
): Promise<{ rows: SafetyContactRow[]; checkable: number }> {
  const dms = conversations.filter((conversation) => conversation.kind === 'dm');
  const rows: SafetyContactRow[] = [];
  let checkable = 0;

  for (const conversation of dms) {
    let safetyNumbers = 0;
    const pairKeys: string[] = [];

    if (e2ee !== null) {
      try {
        const devices = await apiClient.conversationDevices(conversation.id);
        for (const device of devices) {
          if (device.own) continue;
          try {
            let peerNumber = await e2ee.safetyNumberForDevice(device.deviceId);
            if (peerNumber === null) {
              const peerKey = await e2ee.peerIdentitySigningPublicKey(device.deviceId);
              if (peerKey !== null) peerNumber = e2ee.safetyNumberFor(peerKey);
            }
            if (peerNumber === null) continue;
            safetyNumbers += 1;
            // Peer-Fingerprint aus dem Session-State: nur damit ist die
            // Bestätigung an das Fingerprint-Paar gebunden.
            const peerKey = await e2ee.peerIdentitySigningPublicKey(device.deviceId);
            const peerFingerprint = deviceFingerprintFromKey(peerKey);
            if (peerFingerprint !== null && ownFingerprint !== null) {
              pairKeys.push(safetyFingerprintKey(ownFingerprint, peerFingerprint));
            }
          } catch {
            // Einzelnes Gerät nicht auswertbar → überspringen, Karte bleibt ehrlich.
          }
        }
      } catch {
        // conversationDevices fehlgeschlagen → Kontakt ohne Daten.
      }
    }

    if (safetyNumbers > 0) checkable += 1;
    const resolved = resolveContactSafetyConfirmation(conversation.id, pairKeys);
    rows.push({
      conversationId: conversation.id,
      title: contactTitle(conversation),
      hasNumbers: safetyNumbers > 0,
      state: resolved.state,
      confirmedAt: resolved.state === 'confirmed' ? resolved.confirmedAt : null,
    });
  }

  return { rows, checkable };
}

export interface SecurityOverviewOptions {
  /** 1:1-Konversationen für die Safety-Number-Übersicht. */
  conversations: readonly ConversationSummary[];
  /** Injizierbar für Tests (feste „jetzt"-Zeit). */
  now?: Date | undefined;
}

/**
 * Aggregiert alle Kennzahlen für das Sicherheits-Dashboard. Liest bei Mount und
 * bei Änderungen der lokalen Sicherheits-Metadaten neu.
 */
export function useSecurityOverview(options: SecurityOverviewOptions): {
  overview: SecurityOverview;
  refresh: () => void;
} {
  const { conversations, now } = options;
  const { status, fingerprint, e2ee } = useE2EE();
  const preferences = usePreferences();

  const [devices, setDevices] = useState<DeviceOverview>(EMPTY_DEVICES);
  const [safety, setSafety] = useState<SecurityOverview['safety']>({
    contacts: [],
    confirmed: 0,
    reset: 0,
    unconfirmed: 0,
    checkable: 0,
  });
  const [outbox, setOutbox] = useState<SecurityOverview['outbox']>({
    pending: 0,
    unavailable: false,
  });
  const [lastBackupAt, setLastBackupAt] = useState<string | null>(null);
  const [lastRotatedAt, setLastRotatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [identityFirstSeenAt, setIdentityFirstSeenAt] = useState<string | null>(null);

  // `reloadToken` bewusst mitgeführt: „Aktualisieren" soll die Uhr neu lesen,
  // damit Altersangaben nicht auf einem alten Snapshot stehen bleiben.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nowDate = useMemo(() => now ?? new Date(), [now, reloadToken]);

  // Identitätsalter fortschreiben — bewusst im Effekt (localStorage-Schreiben
  // gehört nicht in den Render-Pfad).
  useEffect(() => {
    if (fingerprint === null) {
      setIdentityFirstSeenAt(null);
      return;
    }
    setIdentityFirstSeenAt(
      noteIdentityFingerprint(fingerprint, nowDate) ?? readIdentityFirstSeen(fingerprint),
    );
  }, [fingerprint, nowDate]);

  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  // Neue DM oder neue Key-Epoche (Geräte-/Key-Wechsel) → Safety-Übersicht neu.
  const conversationsKey = securityConversationKey(conversations);

  const load = useCallback(
    async (token: { cancelled: boolean }): Promise<void> => {
      setLoading(true);
      setError(null);

      const failures: string[] = [];
      let deviceOverview = EMPTY_DEVICES;
      try {
        const list = await apiClient.devices();
        if (token.cancelled) return;
        deviceOverview = summarizeDevices(list);
      } catch (cause) {
        failures.push(cause instanceof Error ? cause.message : 'devices');
      }

      const safetyResult = await loadSafetyRows(
        conversationsRef.current,
        fingerprint,
        e2ee,
      ).catch(() => {
        failures.push('safety');
        return { rows: [] as SafetyContactRow[], checkable: 0 };
      });
      if (token.cancelled) return;

      let pending = 0;
      let outboxUnavailable = false;
      try {
        pending = (await listOutboxEntries()).length;
      } catch {
        outboxUnavailable = true;
      }
      if (token.cancelled) return;

      setDevices(deviceOverview);
      setSafety({
        contacts: safetyResult.rows,
        confirmed: safetyResult.rows.filter((row) => row.state === 'confirmed').length,
        reset: safetyResult.rows.filter((row) => row.state === 'reset').length,
        unconfirmed: safetyResult.rows.filter((row) => row.state === 'unconfirmed').length,
        checkable: safetyResult.checkable,
      });
      setOutbox({ pending, unavailable: outboxUnavailable });
      setLastBackupAt(readLastKeyBackup());
      setLastRotatedAt(readLastKeyRotation());
      setError(failures.length > 0 ? failures.join(', ') : null);
      setLoading(false);
    },
    // Bewusst über den Schlüssel-String: neue DM/neue Epoche → neu laden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [conversationsKey, e2ee, fingerprint, reloadToken],
  );

  useEffect(() => {
    const token = { cancelled: false };
    void load(token);
    return () => {
      token.cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    const refresh = (): void => setReloadToken((value) => value + 1);
    window.addEventListener(SECURITY_META_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(SECURITY_META_CHANGED_EVENT, refresh);
  }, []);

  const refresh = useCallback(() => setReloadToken((value) => value + 1), []);

  const backupDays = daysSince(lastBackupAt, nowDate);
  const backupClass = backupAge(lastBackupAt, nowDate);
  const rotationDays = daysSince(lastRotatedAt, nowDate);

  const overview: SecurityOverview = {
    loading,
    error,
    e2ee: {
      status,
      unlocked: status === 'ready',
      fingerprint,
      identityFirstSeenAt,
      identityAgeDays: daysSince(identityFirstSeenAt, nowDate),
    },
    devices,
    safety,
    backup: {
      lastBackupAt,
      ageDays: backupDays,
      age: backupClass,
      tone: backupClass === 'fresh' ? 'success' : backupClass === 'never' ? 'danger' : 'warning',
    },
    rotation: {
      lastRotatedAt,
      ageDays: rotationDays,
      reminderDue: rotationReminderDue(lastRotatedAt, nowDate),
      supported: true,
    },
    outbox,
    autoLockMinutes: preferences.privacy.autoLockMinutes,
    lockOnHide: preferences.privacy.lockOnHide,
  };

  return { overview, refresh };
}

/** Nur für Tests: `conversations`-Schlüssel berechnen (stabil, sortiert). */
export function securityConversationKey(
  conversations: readonly ConversationSummary[],
): string {
  return conversations
    .filter((conversation) => conversation.kind === 'dm')
    .map((conversation) => `${conversation.id}:${conversation.keyEpoch}`)
    .sort()
    .join('|');
}
