import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { Device, MyProfile, PasskeySummary, SessionInfo, ConversationSummary } from '@nexus/protocol';
import { useAuth } from '../auth/AuthProvider';
import { useE2EE } from '../e2ee/E2EEProvider';
import { KeyBackupActions } from '../e2ee/KeyBackupActions';
import { ResetE2EEAction } from '../e2ee/ResetE2EEAction';
import { apiClient } from '../lib/client';
import { SecurityDashboard } from '../components/SecurityDashboard';
import { Alert, Badge, Button, Card, Input } from '../components/ui';
import { AppearanceSettings } from '../components/AppearanceSettings';
import { BrandLockup } from '../components/Brand';
import { DesktopSettings } from '../components/DesktopSettings';
import { ServerSettings } from '../components/ServerSettings';
import { NotificationSettings } from '../components/NotificationSettings';
import { ContactsSettingsCard } from '../components/ContactsSettingsCard';
import { isDesktopClient } from '../lib/desktopSettings';
import {
  CallSettingsCard,
  ChatSettingsCard,
  DataSettingsCard,
  PrivacySettingsCard,
} from '../components/FunctionSettings';
import { PushSettings } from '../notifications/PushSettings';
import { useI18n, useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';
import {
  BellIcon,
  ChevronLeftIcon,
  DatabaseIcon,
  InfoIcon,
  LockIcon,
  MessageIcon,
  MonitorIcon,
  PaletteIcon,
  PhoneIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UserIcon,
  type IconProps,
} from '../components/icons';
import { version as APP_VERSION } from '../../package.json';

const SECTION_IDS = [
  'account',
  'appearance',
  'notifications',
  'chat',
  'calls',
  'privacy',
  'security',
  'data',
  'desktop',
  'about',
] as const;

type SectionId = (typeof SECTION_IDS)[number];

const SECTION_LABEL_KEYS: Record<SectionId, TranslationKey> = {
  account: 'settings.sections.account',
  appearance: 'settings.sections.appearance',
  notifications: 'settings.sections.notifications',
  chat: 'settings.sections.chat',
  calls: 'settings.sections.calls',
  privacy: 'settings.sections.privacy',
  security: 'settings.sections.security',
  data: 'settings.sections.data',
  desktop: 'settings.sections.desktop',
  about: 'settings.sections.about',
};

const SECTION_ICONS: Record<SectionId, (props: IconProps) => ReactNode> = {
  account: UserIcon,
  appearance: PaletteIcon,
  notifications: BellIcon,
  chat: MessageIcon,
  calls: PhoneIcon,
  privacy: LockIcon,
  security: ShieldCheckIcon,
  data: DatabaseIcon,
  desktop: MonitorIcon,
  about: InfoIcon,
};

/** `?section=security` (z. B. aus dem Geräte-Hinweis) → gültige Sektion. */
function sectionFromParam(value: string | null, allowDesktop: boolean): SectionId | null {
  if (value === null) return null;
  if (value === 'desktop' && !allowDesktop) return null;
  return (SECTION_IDS as readonly string[]).includes(value) ? (value as SectionId) : null;
}

/** Zweispaltige Einstellungen: Sektions-Navigation + fokussierter Inhalt. */
export function SettingsPage(): ReactNode {
  const { language, setLanguage, t, locale } = useI18n();
  const { profile, reloadProfile } = useAuth();
  // URL ist die Quelle der Wahrheit: Deep-Links wie `?section=security`
  // (Geräte-Hinweis, System-Notification) landen direkt in der richtigen Sektion.
  const [searchParams, setSearchParams] = useSearchParams();
  const desktopClient = isDesktopClient();
  const section = sectionFromParam(searchParams.get('section'), desktopClient) ?? 'account';
  const setSection = useCallback(
    (next: SectionId): void => {
      setSearchParams(next === 'account' ? {} : { section: next }, { replace: true });
    },
    [setSearchParams],
  );

  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [passkeys, setPasskeys] = useState<PasskeySummary[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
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
      // Nur 1:1-Chats für die Safety-Number-Übersicht; Fehler blockieren
      // die übrigen Sicherheits-Karten nicht.
      try {
        setConversations(await apiClient.listConversations());
      } catch {
        setConversations([]);
      }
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
  const sectionIds: SectionId[] = desktopClient
    ? [...SECTION_IDS]
    : SECTION_IDS.filter((id) => id !== 'desktop');

  return (
    <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 lg:py-10">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <div className="hidden size-10 shrink-0 items-center justify-center rounded-xl border border-nx-border bg-nx-surface-2 text-nx-muted sm:flex">
            <SettingsIcon size={19} />
          </div>
          <div className="min-w-0">
            <h1 className="text-[24px] leading-tight font-semibold tracking-tight text-nx-text">
              {t('settings.title')}
            </h1>
            <p className="mt-1 text-sm text-nx-muted">{t('settings.subtitle')}</p>
          </div>
        </div>
        <Link to="/" className="nx-btn nx-btn-ghost focus-ring">
          <ChevronLeftIcon size={16} />
          {t('common.back')}
        </Link>
      </header>

      {error ? <Alert>{error}</Alert> : null}
      {notice ? (
        <Alert tone="success">
          <span data-testid="settings-notice">{notice}</span>
        </Alert>
      ) : null}

      <div className="grid min-w-0 gap-6 lg:grid-cols-[220px_minmax(0,1fr)] lg:items-start">
        <nav aria-label={t('settings.nav.label')} className="hidden lg:block">
          <div className="nx-card sticky top-6 p-2">
            <p className="nx-label px-2 pt-1 pb-2">{t('settings.nav.label')}</p>
            <ul className="space-y-0.5">
              {sectionIds.map((id) => {
                const Icon = SECTION_ICONS[id];
                const active = section === id;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-testid={`settings-nav-${id}`}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => setSection(id)}
                      className={`nx-nav-item focus-ring ${active ? 'is-active' : ''}`}
                    >
                      <span className="nx-nav-icon">
                        <Icon size={17} />
                      </span>
                      <span className="truncate">{t(SECTION_LABEL_KEYS[id])}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </nav>

        <div className="min-w-0 space-y-5">
          <div
            data-testid="settings-mobile-nav"
            className="sticky top-0 z-30 -mx-4 border-b border-nx-border bg-nx-bg/85 px-4 pb-2 backdrop-blur sm:-mx-6 sm:px-6 lg:hidden"
            style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top))' }}
          >
            <label htmlFor="settings-section-select" className="sr-only">
              {t('settings.nav.label')}
            </label>
            <select
              id="settings-section-select"
              data-testid="settings-section-select"
              className="nx-input focus-ring h-10 min-h-10 py-1.5 text-sm"
              aria-label={t('settings.nav.label')}
              value={section}
              onChange={(event) => setSection(event.target.value as SectionId)}
            >
              {sectionIds.map((id) => (
                <option key={id} value={id}>
                  {t(SECTION_LABEL_KEYS[id])}
                </option>
              ))}
            </select>
          </div>

          <div
            role="region"
            aria-label={t(SECTION_LABEL_KEYS[section])}
            className="min-w-0 space-y-5"
          >
            <section
              data-testid="settings-section-account"
              hidden={section !== 'account'}
              className="space-y-5"
            >
              <AccountCard profile={profile} />
              <ServerSettings variant="settings" />
            </section>

            <section
              data-testid="settings-section-appearance"
              hidden={section !== 'appearance'}
              className="space-y-5"
            >
              <AppearanceSettings />
              <LanguageCard language={language} onChange={setLanguage} />
            </section>

            <section
              data-testid="settings-section-notifications"
              hidden={section !== 'notifications'}
              className="space-y-5"
            >
              <NotificationSettings />
              <PushSettings />
            </section>

            <section
              data-testid="settings-section-chat"
              hidden={section !== 'chat'}
              className="space-y-5"
            >
              <ChatSettingsCard />
            </section>

            <section
              data-testid="settings-section-calls"
              hidden={section !== 'calls'}
              className="space-y-5"
            >
              <CallSettingsCard />
            </section>

            <section
              data-testid="settings-section-privacy"
              hidden={section !== 'privacy'}
              className="space-y-5"
            >
              <PrivacySettingsCard />
            </section>

            <section
              data-testid="settings-section-security"
              hidden={section !== 'security'}
              className="space-y-5"
            >
              {/* Erst bei aktiver Sektion laden: kein Geräte-/Safety-Abruf im Hintergrund. */}
              {section === 'security' ? (
                <SecurityDashboard
                  conversations={conversations}
                  onOpenDevices={() => {
                    document
                      .getElementById('settings-devices-anchor')
                      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                />
              ) : null}

              <Card
                title={t('settings.sessions.title')}
                description={t('settings.sessions.description')}
              >
                <ul className="divide-y divide-nx-border">
                  {sessions.length === 0 ? (
                    <li className="py-3 text-sm text-nx-muted">{t('settings.sessions.empty')}</li>
                  ) : null}
                  {sessions.map((session) => (
                    <li key={session.id} className="flex items-center justify-between gap-4 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-nx-text">
                            {session.deviceName ?? t('settings.sessions.unknownDevice')}
                          </span>
                          {session.current ? (
                            <Badge tone="brand">{t('settings.sessions.current')}</Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-nx-muted">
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
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-nx-border pt-4">
                  <p className="text-xs text-nx-muted">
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
                <div id="settings-devices-anchor" />
                <ul className="divide-y divide-nx-border">
                  {devices.map((device) => (
                    <li key={device.id} className="flex items-center justify-between gap-4 py-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-nx-text">{device.name}</span>
                          {device.revokedAt ? (
                            <Badge tone="neutral">{t('settings.devices.revoked')}</Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-nx-muted">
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
                              const name = window.prompt(
                                t('settings.devices.renamePrompt'),
                                device.name,
                              );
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
                    <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-nx-text">
                      {recoveryCodes.map((code) => (
                        <li
                          key={code}
                          className="rounded-md border border-nx-border bg-nx-surface-2 px-2 py-1 text-center"
                        >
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
                    <p className="text-sm text-nx-muted">{t('settings.totp.scan')}</p>
                    <div className="flex flex-wrap items-start gap-4">
                      <img
                        src={totpSetup.qrDataUrl}
                        alt={t('settings.totp.qrAlt')}
                        className="size-40 rounded-lg border border-nx-border"
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <p className="nx-label">{t('settings.totp.secret')}</p>
                        <code className="block truncate rounded-md border border-nx-border bg-nx-surface-2 px-2 py-1 font-mono text-xs text-nx-text">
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
                <ul className="mb-4 divide-y divide-nx-border">
                  {passkeys.length === 0 ? (
                    <li className="py-3 text-sm text-nx-muted">{t('settings.passkeys.empty')}</li>
                  ) : null}
                  {passkeys.map((passkey) => (
                    <li
                      key={passkey.id}
                      className="flex items-center justify-between gap-4 py-3"
                    >
                      <div>
                        <p className="text-sm font-medium text-nx-text">
                          {passkey.name ?? t('settings.passkeys.fallbackName')}
                        </p>
                        <p className="text-xs text-nx-muted">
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

              <ChatKeysCard />
            </section>

            <section
              data-testid="settings-section-data"
              hidden={section !== 'data'}
              className="space-y-5"
            >
              <DataSettingsCard onOpenSecurity={() => setSection('security')} />
              <Card title={t('settings.data.contacts.title')} description={t('settings.data.contacts.description')}>
                <ContactsSettingsCard />
              </Card>
            </section>

            {desktopClient ? (
              <section
                data-testid="settings-section-desktop"
                hidden={section !== 'desktop'}
                className="space-y-5"
              >
                <DesktopSettings />
              </section>
            ) : null}

            <section
              data-testid="settings-section-about"
              hidden={section !== 'about'}
              className="space-y-5"
            >
              <AboutCard />
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}

function InfoBlock({
  icon,
  title,
  body,
}: {
  icon: ReactNode;
  title: string;
  body: string;
}): ReactNode {
  return (
    <div className="flex gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
      <span className="mt-0.5 shrink-0 text-nx-accent">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-nx-text">{title}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">{body}</p>
      </div>
    </div>
  );
}

function AccountCard({ profile }: { profile: MyProfile | null }): ReactNode {
  const t = useT();
  const { reloadProfile } = useAuth();
  const [displayName, setDisplayName] = useState(profile?.user.displayName ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(profile?.user.displayName ?? '');
  }, [profile?.user.displayName]);

  async function save(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (profile === null) return;
    const trimmed = displayName.trim();
    if (trimmed === '') {
      setError(t('settings.account.displayNameRequired'));
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiClient.updateDisplayName(trimmed);
      await reloadProfile();
      setNotice(t('settings.account.saved'));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('settings.actionError'));
    } finally {
      setBusy(false);
    }
  }

  const unchanged = displayName.trim() === (profile?.user.displayName ?? '');

  return (
    <Card title={t('settings.account.title')} description={t('settings.account.description')}>
      <form onSubmit={(event) => void save(event)} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2">
            <p className="nx-label">{t('settings.account.handle')}</p>
            <p className="mt-1 truncate text-sm text-nx-text">
              {profile ? `@${profile.user.handle}` : '—'}
            </p>
            <p className="mt-0.5 text-[11px] text-nx-faint">
              {t('settings.account.handleReadonly')}
            </p>
          </div>
          <div className="rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2">
            <Input
              label={t('settings.account.displayName')}
              data-testid="account-display-name"
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value);
                setNotice(null);
                setError(null);
              }}
              maxLength={64}
              disabled={profile === null || busy}
              hint={t('settings.account.displayNameHint')}
            />
          </div>
        </div>

        <div className="rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2">
          <p className="nx-label">{t('settings.account.email')}</p>
          <p className="mt-1 truncate text-sm text-nx-text">
            {profile?.email ?? t('settings.account.emailMissing')}
          </p>
        </div>

        {error ? <Alert>{error}</Alert> : null}
        {notice ? (
          <p
            role="status"
            aria-live="polite"
            data-testid="account-save-notice"
            className="text-xs text-nx-muted"
          >
            {notice}
          </p>
        ) : null}

        <div className="flex justify-end">
          <Button
            type="submit"
            data-testid="account-save"
            pending={busy}
            disabled={profile === null || displayName.trim() === '' || unchanged}
          >
            {t('settings.account.save')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

function AboutCard(): ReactNode {
  const t = useT();
  return (
    <Card
      title={t('settings.about.title', { brand: t('brand.name') })}
      description={t('settings.about.description')}
    >
      <div className="space-y-4">
        <div>
          <BrandLockup size={44} showTagline />
          <p className="mt-2 text-xs text-nx-muted">
            {t('settings.about.version')} {APP_VERSION}
          </p>
        </div>
        <InfoBlock
          icon={<ShieldCheckIcon size={17} />}
          title={t('settings.about.e2ee.title')}
          body={t('settings.about.e2ee.body', { brand: t('brand.name') })}
        />
        <InfoBlock
          icon={<InfoIcon size={17} />}
          title={t('settings.about.tech.title')}
          body={t('settings.about.tech.body')}
        />
      </div>
    </Card>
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
          <p className="nx-label">{t('settings.keys.fingerprint')}</p>
          <code className="mt-1 block break-all rounded-md border border-nx-border bg-nx-surface-2 px-2 py-1 font-mono text-xs text-nx-text">
            {fingerprint ?? '—'}
          </code>
        </div>
        <div className="flex justify-end">
          <Button variant="ghost" disabled={status !== 'ready'} onClick={lock}>
            {t('settings.keys.lock')}
          </Button>
        </div>
        <p className="text-xs text-nx-muted">{t('settings.keys.lockHint')}</p>

        <KeyBackupActions />

        <div className="space-y-2 border-t border-nx-danger-border pt-3">
          <p className="text-xs font-semibold tracking-wide text-nx-danger uppercase">
            {t('settings.keys.dangerZone')}
          </p>
          <p className="text-xs text-nx-muted">{t('settings.keys.dangerHint')}</p>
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
        className="nx-segmented"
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
            className={`nx-segment focus-ring ${language === option.value ? 'is-active' : ''}`}
          >
            {t(option.labelKey)}
          </button>
        ))}
      </div>
    </Card>
  );
}
