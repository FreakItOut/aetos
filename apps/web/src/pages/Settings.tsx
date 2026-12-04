import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Device, PasskeySummary, SessionInfo } from '@nexus/protocol';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { KeyBackupActions } from '../e2ee/KeyBackupActions';
import { ResetE2EEAction } from '../e2ee/ResetE2EEAction';
import { apiClient } from '../lib/client';
import { Alert, Badge, Button, Card, Input } from '../components/ui';
import { ServerSettings } from '../components/ServerSettings';
import { NotificationSettings } from '../components/NotificationSettings';
import { PushSettings } from '../notifications/PushSettings';
import { useI18n, useT } from '../i18n/I18nProvider';

export function SettingsPage(): ReactNode {
  const { language, setLanguage, t, locale } = useI18n();
  const { profile, reloadProfile } = useAuth();

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [totpSetup, setTotpSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const load = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      const [nextSessions, nextDevices, nextPasskeys] = await Promise.all([
        apiClient.sessions(),
        apiClient.devices(),
        apiClient.passkeys(),
      ]);
      setSessions(nextSessions);
      setDevices(nextDevices);
      setPasskeys(nextPasskeys);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.loadError'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function withBusy(key: string, action: () => Promise<void>): Promise<void> {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.actionError'));
    } finally {
      setBusy(null);
    }
  }

  const otherSessionCount = sessions.filter((session) => !session.current).length;

  return (
    <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold">{t('settings.title')}</h1>
          <p className="text-sm text-zinc-400">{t('settings.subtitle')}</p>
        </div>
        <Link to="/">
          <Button variant="ghost">{t('common.back')}</Button>
        </Link>
      </header>

      {error ? <Alert>{error}</Alert> : null}
      {notice ? (
        <Alert tone="success">
          <span data-testid="settings-notice">{notice}</span>
        </Alert>
      ) : null}

      <LanguageCard language={language} onChange={setLanguage} />

      <ChatKeysCard />

      <NotificationSettings />

      <PushSettings />

      <ServerSettings variant="settings" />

      <Card
        title={t('settings.sessions.title')}
        description={t('settings.sessions.description')}
      >
        <ul className="divide-y divide-white/5">
          {sessions.length === 0 ? (
            <li className="py-3 text-sm text-zinc-500">{t('settings.sessions.empty')}</li>
          ) : null}
          {sessions.map((session) => (
            <li key={session.id} className="flex items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium text-zinc-100">
                    {session.deviceName ?? t('settings.sessions.unknownDevice')}
                  </span>
                  {session.current ? (
                    <Badge tone="brand">{t('settings.sessions.current')}</Badge>
                  ) : null}
                </div>
                <p className="truncate text-xs text-zinc-500">
                  {session.platform ?? t('settings.sessions.platformUnknown')} ·{' '}
                  {t('settings.sessions.started', {
                    date: new Date(session.createdAt).toLocaleString(locale),
                  })}
                  {session.lastUsedAt
                    ? ` · ${t('settings.sessions.lastUsed', {
                        date: new Date(session.lastUsedAt).toLocaleString(locale),
                      })}`
                    : ''}
                </p>
              </div>
              {session.current ? null : (
                <Button
                  variant="danger"
                  pending={busy === `session:${session.id}`}
                  onClick={() =>
                    void withBusy(`session:${session.id}`, async () => {
                      await apiClient.revokeSession(session.id);
                      await load();
                    })
                  }
                >
                  {t('settings.sessions.revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
          <p className="text-xs text-zinc-500">
            {otherSessionCount === 0
              ? t('settings.sessions.noneOther')
              : t('settings.sessions.otherCount', { count: otherSessionCount })}
          </p>
          <Button
            variant="danger"
            data-testid="sessions-revoke-others"
            pending={busy === 'sessions:revoke-others'}
            disabled={otherSessionCount === 0}
            onClick={() =>
              void withBusy('sessions:revoke-others', async () => {
                const confirmed = window.confirm(
                  t('settings.sessions.confirm', { count: otherSessionCount }),
                );
                if (!confirmed) return;
                const { revoked } = await apiClient.revokeOtherSessions();
                await load();
                setNotice(t('settings.sessions.revoked', { count: revoked }));
              })
            }
          >
            {t('settings.sessions.revokeOthers')}
          </Button>
        </div>
      </Card>

      <Card
        title={t('settings.devices.title')}
        description={t('settings.devices.description')}
      >
        <ul className="divide-y divide-white/5">
          {devices.map((device) => (
            <li key={device.id} className="flex items-center justify-between gap-4 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">{device.name}</span>
                  {device.revokedAt ? (
                    <Badge tone="neutral">{t('settings.devices.revoked')}</Badge>
                  ) : null}
                </div>
                <p className="text-xs text-zinc-500">
                  {device.platform}
                  {device.lastSeenAt
                    ? ` · ${t('settings.devices.lastSeen', {
                        date: new Date(device.lastSeenAt).toLocaleString(locale),
                      })}`
                    : ''}
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="ghost"
                  pending={busy === `rename:${device.id}`}
                  onClick={() =>
                    void withBusy(`rename:${device.id}`, async () => {
                      const name = window.prompt(t('settings.devices.renamePrompt'), device.name);
                      if (!name) return;
                      await apiClient.renameDevice(device.id, name.trim());
                      await load();
                    })
                  }
                >
                  {t('common.rename')}
                </Button>
                {device.revokedAt ? null : (
                  <Button
                    variant="danger"
                    pending={busy === `device:${device.id}`}
                    onClick={() =>
                      void withBusy(`device:${device.id}`, async () => {
                        await apiClient.revokeDevice(device.id);
                        await load();
                      })
                    }
                  >
                    {t('settings.devices.revoke')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </Card>

      <Card
        title={t('settings.totp.title')}
        description={t('settings.totp.description')}
        actions={
          profile?.totpEnabled ? (
            <Badge tone="success">{t('settings.totp.active')}</Badge>
          ) : (
            <Badge>{t('settings.totp.off')}</Badge>
          )
        }
      >
        {recoveryCodes ? (
          <div className="space-y-3">
            <Alert tone="success">{t('settings.totp.recoveryNotice')}</Alert>
            <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-zinc-200">
              {recoveryCodes.map((code) => (
                <li key={code} className="rounded-md bg-white/5 px-2 py-1 text-center">
                  {code}
                </li>
              ))}
            </ul>
            <Button variant="ghost" onClick={() => setRecoveryCodes(null)}>
              {t('settings.totp.understood')}
            </Button>
          </div>
        ) : totpSetup ? (
          <div className="space-y-4">
            <p className="text-sm text-zinc-300">{t('settings.totp.scan')}</p>
            <div className="flex flex-wrap items-start gap-4">
              <img
                src={totpSetup.qrDataUrl}
                alt={t('settings.totp.qrAlt')}
                className="size-40 rounded-lg border border-white/10"
              />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="text-xs tracking-wide text-zinc-500 uppercase">
                  {t('settings.totp.secret')}
                </p>
                <code className="block truncate rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200">
                  {totpSetup.secret}
                </code>
                <Input
                  label={t('settings.totp.code')}
                  value={totpCode}
                  onChange={(event) => setTotpCode(event.target.value)}
                  placeholder="123456"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                />
                <Button
                  pending={busy === 'totp-enable'}
                  onClick={() =>
                    void withBusy('totp-enable', async () => {
                      const result = await apiClient.totpEnable(totpCode.trim());
                      setRecoveryCodes(result.recoveryCodes);
                      setTotpSetup(null);
                      setTotpCode('');
                      await reloadProfile();
                    })
                  }
                >
                  {t('settings.totp.enable')}
                </Button>
              </div>
            </div>
          </div>
        ) : profile?.totpEnabled ? (
          <TOTPDisable
            busy={busy === 'totp-disable'}
            onDisable={(code) =>
              void withBusy('totp-disable', async () => {
                await apiClient.totpDisable(code);
                await reloadProfile();
              })
            }
          />
        ) : (
          <Button
            pending={busy === 'totp-setup'}
            onClick={() =>
              void withBusy('totp-setup', async () => {
                const setup = await apiClient.totpSetup();
                setTotpSetup({ secret: setup.secret, qrDataUrl: setup.qrDataUrl });
              })
            }
          >
            {t('settings.totp.setup')}
          </Button>
        )}
      </Card>

      <Card
        title={t('settings.passkeys.title')}
        description={t('settings.passkeys.description')}
      >
        <ul className="mb-4 divide-y divide-white/5">
          {passkeys.length === 0 ? (
            <li className="py-3 text-sm text-zinc-500">{t('settings.passkeys.empty')}</li>
          ) : null}
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-4 py-3">
              <div>
                <p className="text-sm font-medium text-zinc-100">
                  {passkey.name ?? t('settings.passkeys.fallbackName')}
                </p>
                <p className="text-xs text-zinc-500">
                  {t('settings.passkeys.created', {
                    date: new Date(passkey.createdAt).toLocaleString(locale),
                  })}
                </p>
              </div>
              <Button
                variant="danger"
                pending={busy === `passkey:${passkey.id}`}
                onClick={() =>
                  void withBusy(`passkey:${passkey.id}`, async () => {
                    await apiClient.deletePasskey(passkey.id);
                    await load();
                  })
                }
              >
                {t('settings.passkeys.remove')}
              </Button>
            </li>
          ))}
        </ul>
        <Button
          variant="ghost"
          pending={busy === 'passkey-add'}
          onClick={() =>
            void withBusy('passkey-add', async () => {
              const options = await apiClient.passkeyRegisterOptions();
              const { startRegistration } = await import('@simplewebauthn/browser');
              const response = await startRegistration({ optionsJSON: options as never });
              await apiClient.passkeyRegisterVerify(
                response,
                `Passkey ${new Date().toLocaleDateString('de-DE')}`,
              );
              await load();
              await reloadProfile();
            })
          }
        >
          {t('settings.passkeys.add')}
        </Button>
      </Card>
    </div>
  );
}

/** Eintrag „Chat-Schlüssel": Fingerprint + „Sperren". */
function ChatKeysCard(): ReactNode {
  const t = useT();
  const { status, fingerprint, lock, resetLocalData } = useE2EE();
  return (
    <Card
      title={t('settings.keys.title')}
      description={t('settings.keys.description')}
      actions={
        status === 'ready' ? (
          <Badge tone="success">{t('settings.keys.unlocked')}</Badge>
        ) : (
          <Badge>{t('settings.keys.locked')}</Badge>
        )
      }
    >
      <div className="space-y-3">
        <div>
          <p className="text-xs tracking-wide text-zinc-500 uppercase">
            {t('settings.keys.fingerprint')}
          </p>
          <code className="mt-1 block break-all rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200">
            {fingerprint ?? '—'}
          </code>
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" disabled={status !== 'ready'} onClick={lock}>
            {t('settings.keys.lock')}
          </Button>
        </div>
        <p className="text-xs text-zinc-500">{t('settings.keys.lockHint')}</p>

        <KeyBackupActions />

        <div className="space-y-2 border-t border-rose-400/20 pt-3">
          <p className="text-xs font-semibold tracking-wide text-rose-300 uppercase">
            {t('settings.keys.dangerZone')}
          </p>
          <p className="text-xs text-zinc-500">{t('settings.keys.dangerHint')}</p>
          <ResetE2EEAction
            onReset={async () => {
              await resetLocalData();
              window.location.reload();
            }}
          />
        </div>
      </div>
    </Card>
  );
}

function TOTPDisable({
  busy,
  onDisable,
}: {
  busy: boolean;
  onDisable: (code: string) => void;
}): ReactNode {
  const t = useT();
  const [code, setCode] = useState('');
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="w-40">
        <Input
          label={t('settings.totp.disableLabel')}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder="123456"
          inputMode="numeric"
        />
      </div>
      <Button variant="danger" pending={busy} onClick={() => onDisable(code.trim())}>
        {t('settings.totp.disable')}
      </Button>
    </div>
  );
}

/** Sprachumschalter: wirkt sofort, persistiert in localStorage, setzt `<html lang>`. */
function LanguageCard({
  language,
  onChange,
}: {
  language: 'de' | 'en';
  onChange: (language: 'de' | 'en') => void;
}): ReactNode {
  const t = useT();
  return (
    <Card title={t('settings.language.title')} description={t('settings.language.description')}>
      <div
        className="flex gap-1 rounded-lg bg-white/5 p-1"
        role="group"
        aria-label={t('common.language')}
      >
        {(
          [
            { value: 'de', labelKey: 'common.german' },
            { value: 'en', labelKey: 'common.english' },
          ] as const
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            data-testid={`language-${option.value}`}
            lang={option.value}
            aria-pressed={language === option.value}
            onClick={() => onChange(option.value)}
            className={`focus-ring flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition ${
              language === option.value
                ? 'bg-indigo-500 text-white'
                : 'text-zinc-300 hover:bg-white/5'
            }`}
          >
            {t(option.labelKey)}
          </button>
        ))}
      </div>
    </Card>
  );
}
