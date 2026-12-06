import { useCallback, useState, type ReactNode } from 'react';
import type { ConversationSummary } from '@nexus/protocol';
import { Alert, Badge, Button, Card, Spinner } from '../components/ui';
import { useT } from '../i18n/I18nProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { KeyBackupActions } from '../e2ee/KeyBackupActions';
import { rotateKeysByRevokingOtherSessions } from '../lib/keyRotation';
import {
  BACKUP_FRESH_DAYS,
  BACKUP_STALE_DAYS,
  ROTATION_REMINDER_DAYS,
} from '../lib/securityDashboard';
import {
  useSecurityOverview,
  type SafetyContactRow,
  type SecurityOverview,
} from '../lib/useSecurityDashboard';
import { useI18n } from '../i18n/I18nProvider';

type Tone = 'success' | 'warning' | 'danger' | 'neutral';

const TONE_DOT: Record<Tone, string> = {
  success: 'bg-nx-success',
  warning: 'bg-nx-warning',
  danger: 'bg-nx-danger',
  neutral: 'bg-[var(--nx-faint)]',
};

const TONE_TEXT: Record<Tone, string> = {
  success: 'text-nx-success',
  warning: 'text-nx-warning',
  danger: 'text-nx-danger',
  neutral: 'text-nx-muted',
};

function ToneBadge({ tone, label }: { tone: Tone; label: string }): ReactNode {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium">
      <span aria-hidden className={`size-2 rounded-full ${TONE_DOT[tone]}`} />
      <span className={TONE_TEXT[tone]}>{label}</span>
    </span>
  );
}

/** Kleine Datenzeile in einer Karte (Label links, Wert rechts). */
function MetricRow({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: ReactNode;
  hint?: string | undefined;
  tone?: Tone | undefined;
  testId?: string | undefined;
}): ReactNode {
  return (
    <div
      data-testid={testId}
      className="flex items-start justify-between gap-4 border-b border-nx-border py-2 last:border-b-0"
    >
      <span className="min-w-0 text-xs leading-relaxed text-nx-muted">{label}</span>
      <span className="min-w-0 shrink-0 text-right">
        <span
          className={`block text-sm font-medium ${
            tone === undefined ? 'text-nx-text' : TONE_TEXT[tone]
          }`}
        >
          {value}
        </span>
        {hint !== undefined ? <span className="nx-hint">{hint}</span> : null}
      </span>
    </div>
  );
}

/** Führt die Rotation aus und meldet das Ergebnis (ehrlich, ohne Fake). */
function useRotation(): {
  busy: boolean;
  notice: string | null;
  error: string | null;
  rotate: () => Promise<void>;
  clear: () => void;
} {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const rotate = useCallback(async (): Promise<void> => {
    setBusy(true);
    setNotice(null);
    setError(null);
    try {
      const result = await rotateKeysByRevokingOtherSessions();
      if (result.rotated) {
        setNotice(t('security.rotation.done', { count: result.revoked }));
      } else {
        setNotice(t('security.rotation.nothingToDo'));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.actionError'));
    } finally {
      setBusy(false);
    }
  }, [t]);

  const clear = useCallback(() => {
    setNotice(null);
    setError(null);
  }, []);

  return { busy, notice, error, rotate, clear };
}

export interface SecurityDashboardProps {
  /** 1:1-Kontakte für die Safety-Number-Übersicht (alle Konversationen). */
  conversations?: readonly ConversationSummary[] | undefined;
  /** Injizierbar für Tests. */
  now?: Date | undefined;
  /** Öffnet die Geräte-Karte in der Sicherheitssektion. */
  onOpenDevices?: (() => void) | undefined;
}

/**
 * Kompaktes Sicherheits-Dashboard: Ampeln + Klartext für E2EE-Status,
 * Geräte, Safety-Number-Abdeckung, Key-Sicherung, Rotation und Outbox.
 * Alle Aktionen sind bereits vorhandene Pfade (Sichern, Geräte, Sperren,
 * Sitzungen widerrufen); die Karte selbst liest nur.
 */
export function SecurityDashboard({
  conversations = [],
  now,
  onOpenDevices,
}: SecurityDashboardProps): ReactNode {
  const t = useT();
  const { locale } = useI18n();
  const { lock } = useE2EE();
  const { overview, refresh } = useSecurityOverview({ conversations, now });
  const rotation = useRotation();

  // „Jetzt sichern" ohne Passphrase-Formular: direkt zur Sicherungs-Sektion.
  const [showBackup, setShowBackup] = useState(false);

  const { e2ee, devices, safety, backup, outbox } = overview;
  const fingerprintLabel = e2ee.fingerprint ?? t('common.unknown');
  const e2eeTone: Tone = e2ee.unlocked ? 'success' : 'warning';
  const e2eeLabel = e2ee.unlocked ? t('security.e2ee.unlocked') : t('security.e2ee.locked');

  const devicesTone: Tone = devices.active > 1 ? 'warning' : 'success';
  const devicesLabel = t('security.devices.activeCount', { count: devices.active });

  const safetyTone: Tone =
    safety.reset > 0
      ? 'danger'
      : safety.checkable === 0
        ? 'neutral'
        : safety.confirmed === safety.checkable
          ? 'success'
          : 'warning';

  const backupTone: Tone =
    backup.age === 'fresh' ? 'success' : backup.age === 'never' ? 'danger' : 'warning';
  const outboxTone: Tone = outbox.pending > 0 ? 'warning' : 'success';

  const dateText = (iso: string | null): string =>
    iso === null ? t('security.never') : new Date(iso).toLocaleString(locale);

  const daysText = (days: number | null): string =>
    days === null ? t('security.unknownAge') : t('security.ageDays', { count: days });

  return (
    <div className="space-y-5" data-testid="security-dashboard">
      {rotation.notice !== null ? (
        <Alert tone="success">
          <span data-testid="security-rotation-notice">{rotation.notice}</span>
        </Alert>
      ) : null}
      {rotation.error !== null ? <Alert>{rotation.error}</Alert> : null}
      {overview.error !== null ? (
        <Alert tone="info">
          {t('security.partialError')}
        </Alert>
      ) : null}

      {/* Rotation-Erinnerung: dezenter Banner ab 60 Tagen. Ist das Alter
          unbekannt, bleibt es bei der ehrlichen Angabe in der Karte. */}
      {overview.rotation.reminderDue ? (
        <div
          data-testid="security-rotation-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-warning-border bg-nx-warning-soft px-3 py-2"
        >
          <p className="min-w-0 text-xs leading-relaxed text-nx-text">
            <span className="font-semibold">{t('security.rotation.bannerTitle')}</span>{' '}
            {t('security.rotation.bannerBody', {
              count: overview.rotation.ageDays ?? ROTATION_REMINDER_DAYS,
            })}
          </p>
          <Button
            data-testid="security-rotation-banner-action"
            pending={rotation.busy}
            onClick={() => void rotation.rotate()}
          >
            {t('security.rotation.action')}
          </Button>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        {/* ── E2EE-Status ─────────────────────────────────────────────── */}
        <Card title={t('security.e2ee.title')} description={t('security.e2ee.description')}>
          <div className="space-y-1">
            <MetricRow
              label={t('security.e2ee.state')}
              testId="security-e2ee-state"
              value={e2eeLabel}
              tone={e2eeTone}
            />
            <MetricRow
              label={t('security.e2ee.fingerprint')}
              testId="security-e2ee-fingerprint"
              value={<code className="font-mono text-xs break-all">{fingerprintLabel}</code>}
            />
            <MetricRow
              label={t('security.e2ee.identityAge')}
              testId="security-e2ee-identity-age"
              value={daysText(e2ee.identityAgeDays)}
              hint={
                e2ee.identityFirstSeenAt === null
                  ? t('security.e2ee.identityAgeUnknown')
                  : t('security.e2ee.identityFirstSeen', { date: dateText(e2ee.identityFirstSeenAt) })
              }
            />
          </div>
          <div className="mt-3 flex justify-end">
            <Button
              variant="ghost"
              data-testid="security-lock"
              disabled={!e2ee.unlocked}
              onClick={lock}
            >
              {t('settings.keys.lock')}
            </Button>
          </div>
        </Card>

        {/* ── Geräte ──────────────────────────────────────────────────── */}
        <Card title={t('security.devices.title')} description={t('security.devices.description')}>
          {overview.loading ? (
            <div className="flex justify-center py-6 text-nx-muted">
              <Spinner />
            </div>
          ) : (
            <div className="space-y-1">
              <MetricRow
                label={t('security.devices.active')}
                testId="security-devices-active"
                value={devicesLabel}
                tone={devicesTone}
              />
              <MetricRow
                label={t('security.devices.thisDevice')}
                testId="security-devices-current"
                value={
                  devices.current === null
                    ? t('security.devices.currentUnknown')
                    : `${devices.current.name} · ${devices.current.platform}`
                }
              />
              <MetricRow
                label={t('security.devices.lastAccess')}
                testId="security-devices-last-seen"
                value={dateText(devices.lastSeenAt)}
                hint={devices.lastSeenDeviceName ?? undefined}
              />
            </div>
          )}
          <div className="mt-3 flex justify-end">
            <Button
              variant="ghost"
              data-testid="security-open-devices"
              onClick={onOpenDevices ?? (() => undefined)}
            >
              {t('security.devices.manage')}
            </Button>
          </div>
        </Card>

        {/* ── Safety Numbers ──────────────────────────────────────────── */}
        <Card title={t('security.safety.title')} description={t('security.safety.description')}>
          {overview.loading ? (
            <div className="flex justify-center py-6 text-nx-muted">
              <Spinner />
            </div>
          ) : safety.contacts.length === 0 ? (
            <p className="py-3 text-sm text-nx-muted">{t('security.safety.empty')}</p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <ToneBadge
                  tone={safetyTone}
                  label={t('security.safety.summary', {
                    confirmed: safety.confirmed,
                    total: safety.checkable,
                  })}
                />
                {safety.reset > 0 ? (
                  <Badge>
                    <span className="text-nx-danger">{t('security.safety.resetCount', { count: safety.reset })}</span>
                  </Badge>
                ) : null}
              </div>
              <ul className="space-y-1.5">
                {safety.contacts.map((row) => (
                  <SafetyRow key={row.conversationId} row={row} locale={locale} />
                ))}
              </ul>
            </div>
          )}
        </Card>

        {/* ── Key-Sicherung ───────────────────────────────────────────── */}
        <Card title={t('security.backup.title')} description={t('security.backup.description')}>
          <div className="space-y-1">
            <MetricRow
              label={t('security.backup.last')}
              testId="security-backup-last"
              value={
                backup.age === 'never'
                  ? t('security.backup.never')
                  : dateText(backup.lastBackupAt)
              }
              hint={backup.age === 'never' ? t('security.backup.warning') : daysText(backup.ageDays)}
              tone={backupTone}
            />
            <MetricRow
              label={t('security.backup.recommendation')}
              value={t('security.backup.recommendationBody', {
                fresh: BACKUP_FRESH_DAYS,
                stale: BACKUP_STALE_DAYS,
              })}
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            {!showBackup ? (
              <Button
                data-testid="security-backup-now"
                onClick={() => setShowBackup(true)}
              >
                {t('security.backup.now')}
              </Button>
            ) : (
              <Button
                variant="ghost"
                data-testid="security-backup-hide"
                onClick={() => setShowBackup(false)}
              >
                {t('common.cancel')}
              </Button>
            )}
          </div>
          {showBackup ? (
            <div className="mt-3 border-t border-nx-border pt-3" data-testid="security-backup-panel">
              <p className="mb-2 text-xs leading-relaxed text-nx-muted">
                {t('security.backup.nowHint')}
              </p>
              <KeyBackupActions onBackupCreated={() => {
                // Zeitstempel setzt KeyBackupActions selbst; hier nur neu lesen.
                setShowBackup(false);
                refresh();
              }} />
            </div>
          ) : null}
        </Card>

        {/* ── Rotation + Outbox + Auto-Lock ───────────────────────────── */}
        <Card title={t('security.rotation.title')} description={t('security.rotation.description')}>
          <div className="space-y-1">
            <MetricRow
              label={t('security.rotation.last')}
              testId="security-rotation-last"
              value={
                overview.rotation.lastRotatedAt === null
                  ? t('security.rotation.unknown')
                  : daysText(overview.rotation.ageDays)
              }
              hint={
                overview.rotation.lastRotatedAt === null
                  ? t('security.rotation.unknownHint')
                  : dateText(overview.rotation.lastRotatedAt)
              }
            />
            <MetricRow
              label={t('security.outbox.title')}
              testId="security-outbox-pending"
              value={
                outbox.unavailable
                  ? t('security.outbox.unavailable')
                  : t('security.outbox.count', { count: outbox.pending })
              }
              tone={outbox.unavailable ? 'neutral' : outboxTone}
            />
            <MetricRow
              label={t('security.autoLock.title')}
              testId="security-auto-lock"
              value={
                overview.autoLockMinutes === 0
                  ? t('security.autoLock.never')
                  : t('security.autoLock.minutes', { count: overview.autoLockMinutes })
              }
              hint={
                overview.lockOnHide
                  ? t('security.autoLock.lockOnHide')
                  : t('security.autoLock.noLockOnHide')
              }
            />
          </div>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] leading-relaxed text-nx-faint">
              {t('security.rotation.explanation')}
            </p>
            <Button
              variant="ghost"
              data-testid="security-rotate"
              pending={rotation.busy}
              onClick={() => void rotation.rotate()}
            >
              {t('security.rotation.action')}
            </Button>
          </div>
        </Card>
      </div>
    </div>
  );
}

function SafetyRow({ row, locale }: { row: SafetyContactRow; locale: string }): ReactNode {
  const t = useT();
  const tone: Tone = row.state === 'confirmed' ? 'success' : row.state === 'reset' ? 'danger' : 'neutral';
  const label =
    row.state === 'confirmed'
      ? t('security.safety.confirmedAt', {
          date: row.confirmedAt === null ? '' : new Date(row.confirmedAt).toLocaleDateString(locale),
        })
      : row.state === 'reset'
        ? t('security.safety.reset')
        : row.hasNumbers
          ? t('security.safety.unconfirmed')
          : t('security.safety.noNumber');
  return (
    <li
      data-testid={`security-safety-${row.conversationId}`}
      className="flex items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2"
    >
      <span className="min-w-0 truncate text-sm text-nx-text">{row.title}</span>
      <ToneBadge tone={tone} label={label} />
    </li>
  );
}

/** Nur für Verbraucher/Tests: die Aggregat-Typen bleiben exportiert. */
export type SecurityDashboardOverview = SecurityOverview;
