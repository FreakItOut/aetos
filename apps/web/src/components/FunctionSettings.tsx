import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card, Switch } from './ui';
import {
  getNotificationPermission,
  NOTIFICATIONS_CHANGED_EVENT,
  notificationsContentEnabled,
  setNotificationsContentEnabled,
} from '../notifications/notifications';
import {
  DatabaseIcon,
  KeyIcon,
  LockIcon,
  ShieldCheckIcon,
} from './icons';
import { useI18n, useT } from '../i18n/I18nProvider';
import { clearAllDrafts, DRAFTS_CHANGED_EVENT, listDrafts, type StoredDraft } from '../chat/drafts';
import { resetAppearance } from '../lib/appearance';
import {
  AUTO_LOCK_MINUTE_OPTIONS,
  updatePreferences,
  usePreferences,
  type AutoLockMinutes,
} from '../lib/preferences';
import { listAudioDevices, type AudioDevices } from '../lib/mediaDevices';
import { clearAppCaches, formatMB, readStorageEstimateMB, type StorageEstimateMB } from '../lib/storageTools';
import { clearAllEditHistory } from '../lib/editHistory';
import { clearAllUnreadMarkers } from '../lib/unreadMarkers';
import { ringtone } from '../call/ringtone';

const EMPTY_DEVICES: AudioDevices = { inputs: [], outputs: [], outputsSupported: true };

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

function useDraftOverview(): {
  drafts: StoredDraft[];
  clear: () => void;
} {
  const [drafts, setDrafts] = useState<StoredDraft[]>(() => listDrafts());
  useEffect(() => {
    const sync = (): void => setDrafts(listDrafts());
    window.addEventListener(DRAFTS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(DRAFTS_CHANGED_EVENT, sync);
  }, []);
  const clear = useCallback(() => {
    clearAllDrafts();
    setDrafts([]);
  }, []);
  return { drafts, clear };
}

export function ChatSettingsCard(): ReactNode {
  const t = useT();
  const preferences = usePreferences();
  const { drafts, clear } = useDraftOverview();
  const [notice, setNotice] = useState<string | null>(null);

  function updateChat(patch: Partial<typeof preferences.chat>): void {
    updatePreferences({ chat: { ...preferences.chat, ...patch } });
  }

  return (
    <div className="space-y-5">
      <Card title={t('settings.chat.title')} description={t('settings.chat.description')}>
        <div className="space-y-3">
          <Switch
            checked={preferences.chat.enterToSend}
            onChange={(enterToSend) => updateChat({ enterToSend })}
            label={t('settings.chat.enterToSend.title')}
            description={t('settings.chat.enterToSend.body')}
            testId="chat-enter-to-send"
          />
          <Switch
            checked={preferences.chat.readReceipts}
            onChange={(readReceipts) => updateChat({ readReceipts })}
            label={t('settings.chat.readReceipts.title')}
            description={t('settings.chat.readReceipts.body')}
            testId="chat-read-receipts"
          />
          <Switch
            checked={preferences.chat.typingSend}
            onChange={(typingSend) => updateChat({ typingSend })}
            label={t('settings.chat.typingSend.title')}
            description={t('settings.chat.typingSend.body')}
            testId="chat-typing-send"
          />
          <Switch
            checked={preferences.chat.typingShow}
            onChange={(typingShow) => updateChat({ typingShow })}
            label={t('settings.chat.typingShow.title')}
            description={t('settings.chat.typingShow.body')}
            testId="chat-typing-show"
          />
          <Switch
            checked={preferences.chat.autoLoadImages}
            onChange={(autoLoadImages) => updateChat({ autoLoadImages })}
            label={t('settings.chat.autoLoadImages.title')}
            description={t('settings.chat.autoLoadImages.body')}
            testId="chat-auto-load-images"
          />
        </div>
      </Card>

      <Card
        title={t('settings.chat.drafts.title')}
        description={t('settings.chat.drafts.body')}
        actions={
          drafts.length > 0 ? (
            <Badge tone="brand">{t('settings.chat.drafts.count', { count: drafts.length })}</Badge>
          ) : null
        }
      >
        <div className="space-y-3">
          {drafts.length === 0 ? (
            <p className="text-sm text-nx-muted">{t('settings.chat.drafts.empty')}</p>
          ) : (
            <ul className="space-y-2">
              {drafts.slice(0, 5).map((draft) => (
                <li
                  key={draft.conversationId}
                  className="rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2"
                >
                  <p className="truncate text-sm text-nx-text">{draft.text}</p>
                  <p className="mt-0.5 truncate font-mono text-[10px] text-nx-faint">
                    {draft.conversationId}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-nx-muted">
              {drafts.length > 5
                ? t('settings.chat.drafts.more', { count: drafts.length - 5 })
                : t('settings.chat.drafts.hint')}
            </span>
            <Button
              variant="ghost"
              data-testid="chat-clear-drafts"
              disabled={drafts.length === 0}
              onClick={() => {
                const count = drafts.length;
                clear();
                setNotice(t('settings.chat.drafts.cleared', { count }));
              }}
            >
              {t('settings.chat.drafts.clear')}
            </Button>
          </div>
          {notice ? (
            <p role="status" aria-live="polite" className="text-xs text-nx-muted">
              {notice}
            </p>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

export function CallSettingsCard(): ReactNode {
  const t = useT();
  const preferences = usePreferences();
  const [devices, setDevices] = useState<AudioDevices>(EMPTY_DEVICES);

  useEffect(() => {
    let cancelled = false;
    void listAudioDevices().then((next) => {
      if (!cancelled) setDevices(next);
    });
    const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    const onChange = (): void => {
      void listAudioDevices().then((next) => {
        if (!cancelled) setDevices(next);
      });
    };
    media?.addEventListener?.('devicechange', onChange);
    return () => {
      cancelled = true;
      media?.removeEventListener?.('devicechange', onChange);
    };
  }, []);

  function updateCalls(patch: Partial<typeof preferences.calls>): void {
    updatePreferences({ calls: { ...preferences.calls, ...patch } });
  }

  const micKnown =
    preferences.calls.micDeviceId === null ||
    devices.inputs.some((device) => device.deviceId === preferences.calls.micDeviceId);
  const speakerKnown =
    preferences.calls.speakerDeviceId === null ||
    devices.outputs.some((device) => device.deviceId === preferences.calls.speakerDeviceId);

  return (
    <Card title={t('settings.calls.title')} description={t('settings.calls.description')}>
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="nx-label">{t('settings.calls.mic.title')}</span>
            <select
              data-testid="call-mic-device"
              className="nx-input focus-ring"
              value={preferences.calls.micDeviceId ?? ''}
              onChange={(event) =>
                updateCalls({ micDeviceId: event.target.value === '' ? null : event.target.value })
              }
            >
              <option value="">{t('settings.calls.devices.systemDefault')}</option>
              {!micKnown ? (
                <option value={preferences.calls.micDeviceId ?? ''}>
                  {t('settings.calls.devices.unavailable')}
                </option>
              ) : null}
              {devices.inputs.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
            <span className="nx-hint">{t('settings.calls.mic.body')}</span>
          </label>

          <label className="block space-y-1.5">
            <span className="nx-label">{t('settings.calls.speaker.title')}</span>
            <select
              data-testid="call-speaker-device"
              className="nx-input focus-ring"
              value={preferences.calls.speakerDeviceId ?? ''}
              disabled={!devices.outputsSupported}
              onChange={(event) =>
                updateCalls({
                  speakerDeviceId: event.target.value === '' ? null : event.target.value,
                })
              }
            >
              <option value="">{t('settings.calls.devices.systemDefault')}</option>
              {!speakerKnown ? (
                <option value={preferences.calls.speakerDeviceId ?? ''}>
                  {t('settings.calls.devices.unavailable')}
                </option>
              ) : null}
              {devices.outputs.map((device) => (
                <option key={device.deviceId} value={device.deviceId}>
                  {device.label}
                </option>
              ))}
            </select>
            <span className="nx-hint">
              {devices.outputsSupported
                ? t('settings.calls.speaker.body')
                : t('settings.calls.speaker.unsupported')}
            </span>
          </label>
        </div>

        <Switch
          checked={preferences.calls.startMuted}
          onChange={(startMuted) => updateCalls({ startMuted })}
          label={t('settings.calls.startMuted.title')}
          description={t('settings.calls.startMuted.body')}
          testId="calls-start-muted"
        />

        <Switch
          checked={preferences.calls.noiseSuppression}
          onChange={(noiseSuppression) => updateCalls({ noiseSuppression })}
          label={t('settings.calls.noise.title')}
          description={t('settings.calls.noise.body')}
          testId="calls-noise-suppression"
        />

        <hr className="nx-divider" />

        <Switch
          checked={preferences.calls.ringtoneMuted}
          onChange={(ringtoneMuted) => updateCalls({ ringtoneMuted })}
          label={t('settings.calls.ringtone.title')}
          description={t('settings.calls.ringtone.body')}
          testId="calls-mute-ringtone"
        />

        <label className="block space-y-1.5">
          <span className="flex items-center justify-between gap-3">
            <span className="nx-label">{t('settings.calls.volume.title')}</span>
            <span className="text-xs tabular-nums text-nx-muted">
              {preferences.calls.ringtoneVolume}%
            </span>
          </span>
          <input
            data-testid="calls-ringtone-volume"
            type="range"
            min={0}
            max={100}
            step={5}
            value={preferences.calls.ringtoneVolume}
            onChange={(event) => {
              const ringtoneVolume = Number(event.target.value);
              updateCalls({ ringtoneVolume });
              ringtone.setVolume(ringtoneVolume / 100);
            }}
            className="w-full accent-[var(--nx-accent-solid)]"
            aria-label={t('settings.calls.volume.title')}
          />
          <span className="nx-hint">{t('settings.calls.volume.body')}</span>
        </label>

        <InfoBlock
          icon={<ShieldCheckIcon size={17} />}
          title={t('settings.calls.security.title')}
          body={t('settings.calls.security.body')}
        />
      </div>
    </Card>
  );
}

function NotificationContentToggle(): ReactNode {
  const t = useT();
  const [content, setContent] = useState(() => notificationsContentEnabled());
  const [permission, setPermission] = useState(() => getNotificationPermission());

  useEffect(() => {
    const sync = (): void => {
      setContent(notificationsContentEnabled());
      setPermission(getNotificationPermission());
    };
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, sync);
    return () => window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, sync);
  }, []);

  return (
    <Switch
      checked={content}
      disabled={permission !== 'granted'}
      onChange={(next) => {
        setNotificationsContentEnabled(next);
        setContent(next);
      }}
      label={t('notifications.content')}
      description={t('notifications.contentHint')}
      testId="notifications-content"
    />
  );
}

export function PrivacySettingsCard(): ReactNode {
  const t = useT();
  const preferences = usePreferences();

  function updateChat(patch: Partial<typeof preferences.chat>): void {
    updatePreferences({ chat: { ...preferences.chat, ...patch } });
  }

  function updatePrivacy(patch: Partial<typeof preferences.privacy>): void {
    updatePreferences({ privacy: { ...preferences.privacy, ...patch } });
  }

  return (
    <Card title={t('settings.privacy.title')} description={t('settings.privacy.description')}>
      <div className="space-y-3">
        <Switch
          checked={preferences.chat.readReceipts}
          onChange={(readReceipts) => updateChat({ readReceipts })}
          label={t('settings.chat.readReceipts.title')}
          description={t('settings.chat.readReceipts.body')}
          testId="privacy-read-receipts"
        />
        <Switch
          checked={preferences.chat.typingSend}
          onChange={(typingSend) => updateChat({ typingSend })}
          label={t('settings.chat.typingSend.title')}
          description={t('settings.chat.typingSend.body')}
          testId="privacy-typing-send"
        />
        <Switch
          checked={preferences.chat.typingShow}
          onChange={(typingShow) => updateChat({ typingShow })}
          label={t('settings.chat.typingShow.title')}
          description={t('settings.chat.typingShow.body')}
          testId="privacy-typing-show"
        />

        <div className="rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <NotificationContentToggle />
        </div>

        <hr className="nx-divider" />

        <label className="block space-y-1.5">
          <span className="nx-label">{t('settings.privacy.autoLock.title')}</span>
          <select
            data-testid="privacy-auto-lock"
            className="nx-input focus-ring"
            value={preferences.privacy.autoLockMinutes}
            onChange={(event) =>
              updatePrivacy({ autoLockMinutes: Number(event.target.value) as AutoLockMinutes })
            }
          >
            {AUTO_LOCK_MINUTE_OPTIONS.map((minutes) => (
              <option key={minutes} value={minutes}>
                {minutes === 0
                  ? t('settings.privacy.autoLock.never')
                  : t('settings.privacy.autoLock.minutes', { count: minutes })}
              </option>
            ))}
          </select>
          <span className="nx-hint">{t('settings.privacy.autoLock.body')}</span>
        </label>

        <Switch
          checked={preferences.privacy.lockOnHide}
          onChange={(lockOnHide) => updatePrivacy({ lockOnHide })}
          label={t('settings.privacy.autoLock.hide.title')}
          description={t('settings.privacy.autoLock.hide.body')}
          testId="privacy-lock-on-hide"
        />

        <hr className="nx-divider" />

        <InfoBlock
          icon={<LockIcon size={17} />}
          title={t('settings.privacy.e2ee.title')}
          body={t('settings.privacy.e2ee.body')}
        />
        <InfoBlock
          icon={<DatabaseIcon size={17} />}
          title={t('settings.privacy.local.title')}
          body={t('settings.privacy.local.body')}
        />
      </div>
    </Card>
  );
}

/** Lokale Chatdaten aufräumen: Edit-Historien und „neu seit"-Marker. */
function LocalChatDataActions({ onNotice }: { onNotice: (text: string) => void }): ReactNode {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
      <div className="min-w-0">
        <p className="text-sm font-medium text-nx-text">{t('settings.data.localChat.title')}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
          {t('settings.data.localChat.body')}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button
          variant="ghost"
          data-testid="settings-clear-edit-history"
          className="px-2.5 py-1.5 text-xs"
          onClick={() => {
            const count = clearAllEditHistory();
            onNotice(t('settings.data.localChat.historyCleared', { count }));
          }}
        >
          {t('settings.data.localChat.clearHistory')}
        </Button>
        <Button
          variant="ghost"
          data-testid="settings-clear-unread-markers"
          className="px-2.5 py-1.5 text-xs"
          onClick={() => {
            const count = clearAllUnreadMarkers();
            onNotice(t('settings.data.localChat.markersCleared', { count }));
          }}
        >
          {t('settings.data.localChat.clearMarkers')}
        </Button>
      </div>
    </div>
  );
}

export function DataSettingsCard({
  onOpenSecurity,
  reload = () => window.location.reload(),
}: {
  onOpenSecurity?: (() => void) | undefined;
  /** Testbarer Reload. */
  reload?: (() => void) | undefined;
}): ReactNode {
  const t = useT();
  const { locale } = useI18n();
  const { drafts, clear } = useDraftOverview();
  const [notice, setNotice] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<StorageEstimateMB | null | undefined>(undefined);
  const [clearingCache, setClearingCache] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void readStorageEstimateMB().then((next) => {
      if (!cancelled) setEstimate(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Card title={t('settings.data.title')} description={t('settings.data.description')}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-nx-text">{t('settings.data.drafts.title')}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {drafts.length === 0
                ? t('settings.data.drafts.none')
                : t('settings.data.drafts.count', { count: drafts.length })}
            </p>
          </div>
          <Button
            variant="ghost"
            data-testid="settings-clear-drafts"
            disabled={drafts.length === 0}
            onClick={() => {
              const count = drafts.length;
              clear();
              setNotice(t('settings.data.drafts.cleared', { count }));
            }}
          >
            {t('settings.data.drafts.clear')}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-nx-text">{t('settings.data.cache.title')}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {t('settings.data.cache.body')}
            </p>
          </div>
          <Button
            variant="ghost"
            data-testid="settings-clear-cache"
            pending={clearingCache}
            onClick={() => {
              setClearingCache(true);
              void clearAppCaches().finally(() => {
                reload();
                setClearingCache(false);
              });
            }}
          >
            {t('settings.data.cache.action')}
          </Button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-nx-text">{t('settings.data.storage.title')}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {estimate === undefined
                ? t('settings.data.storage.loading')
                : estimate === null
                  ? t('settings.data.storage.unknown')
                  : t('settings.data.storage.usage', {
                      usage: formatMB(estimate.usageMB, locale),
                      quota: formatMB(estimate.quotaMB, locale),
                    })}
            </p>
          </div>
          <Badge tone="neutral">
            <DatabaseIcon size={13} />
            {t('settings.data.storage.badge')}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-nx-text">{t('settings.data.keys.title')}</p>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {t('settings.data.keys.body')}
            </p>
          </div>
          {onOpenSecurity ? (
            <Button
              variant="ghost"
              data-testid="data-open-security"
              className="px-2.5 py-1.5 text-xs"
              onClick={onOpenSecurity}
            >
              <KeyIcon size={14} />
              {t('settings.data.keys.action')}
            </Button>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-nx-text">
              {t('settings.data.appearance.title')}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
              {t('settings.data.appearance.body')}
            </p>
          </div>
          <Button
            variant="ghost"
            data-testid="settings-reset-appearance"
            onClick={() => {
              resetAppearance();
              setNotice(t('settings.data.appearance.resetDone'));
            }}
          >
            {t('settings.data.appearance.reset')}
          </Button>
        </div>

        {notice ? (
          <p role="status" aria-live="polite" className="text-xs text-nx-muted">
            {notice}
          </p>
        ) : null}

        <LocalChatDataActions onNotice={setNotice} />

        <Alert tone="info">{t('settings.data.local.body')}</Alert>
      </div>
    </Card>
  );
}
