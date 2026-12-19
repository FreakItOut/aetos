import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Card, Switch } from './ui';
import { ClientUpdateSettings } from './ClientUpdateSettings';
import { useT } from '../i18n/I18nProvider';
import {
  getClientAutostart,
  getDesktopCapabilities,
  getDesktopSettings,
  isDesktopClient,
  saveDesktopSettings,
  setClientAutostart,
  type DesktopSettings as DesktopSettingsValue,
} from '../lib/desktopSettings';

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message.trim() !== '' ? cause.message : fallback;
}

/**
 * Desktop-Sektion der Einstellungen: nur in der Tauri-WebView sichtbar.
 *
 * Im Browser existiert weder Tray noch Registry-Zugriff, deshalb wird die
 * Sektion komplett ausgeblendet (nicht nur deaktiviert).
 */
export function DesktopSettings(): ReactNode {
  if (!isDesktopClient()) return null;
  return <DesktopSettingsCard />;
}

function DesktopSettingsCard(): ReactNode {
  const t = useT();
  const [settings, setSettings] = useState<DesktopSettingsValue | null>(null);
  const [autostart, setAutostart] = useState(false);
  // Ohne Capability-Antwort bleibt der Schalter sichtbar (Windows ist der
  // Zielpfad); nur ein explizites `false` blendet ihn aus.
  const [autostartSupported, setAutostartSupported] = useState(true);
  const [busy, setBusy] = useState<'settings' | 'autostart' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const capabilities = await getDesktopCapabilities();
        if (!cancelled) setAutostartSupported(capabilities.autostart);
      } catch {
        // Ältere Shell ohne den Command: Windows-Annahme beibehalten.
        if (!cancelled) setAutostartSupported(true);
      }

      try {
        const next = await getDesktopSettings();
        if (cancelled) return;
        setSettings(next);
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause, t('settings.desktop.loadError')));
        return;
      }

      try {
        const enabled = await getClientAutostart();
        if (!cancelled) setAutostart(enabled);
      } catch {
        // Autostart ist Windows-only; ein Fehler darf die übrigen Schalter
        // nicht blockieren.
        if (!cancelled) setAutostart(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [t]);

  async function updateSettings(patch: Partial<DesktopSettingsValue>): Promise<void> {
    if (settings === null || busy !== null) return;
    const previous = settings;
    const next = { ...settings, ...patch };

    setBusy('settings');
    setError(null);
    setSettings(next);

    try {
      // Das Backend schreibt bei aktivem Autostart den `--minimized`-Anteil
      // des Run-Werts selbst mit; hier genügt der Einstellungs-Save.
      setSettings(await saveDesktopSettings(next));
    } catch (cause) {
      setSettings(previous);
      setError(errorMessage(cause, t('settings.desktop.saveError')));
    } finally {
      setBusy(null);
    }
  }

  async function updateAutostart(enabled: boolean): Promise<void> {
    if (busy !== null) return;
    setBusy('autostart');
    setError(null);
    try {
      setAutostart(await setClientAutostart(enabled));
    } catch (cause) {
      setError(errorMessage(cause, t('settings.desktop.saveError')));
    } finally {
      setBusy(null);
    }
  }

  if (settings === null && error === null) {
    return (
      <Card title={t('settings.desktop.title')} description={t('settings.desktop.description')}>
        <p data-testid="desktop-settings-loading" className="text-sm text-nx-muted">
          {t('common.loading')}
        </p>
      </Card>
    );
  }

  return (
    <Card title={t('settings.desktop.title')} description={t('settings.desktop.description')}>
      <div data-testid="desktop-settings" className="space-y-2.5">
        {error ? (
          <div data-testid="desktop-settings-error">
            <Alert>{error}</Alert>
          </div>
        ) : null}

        {autostartSupported ? (
          <Switch
            testId="desktop-autostart"
            checked={autostart}
            disabled={busy !== null}
            onChange={(enabled) => void updateAutostart(enabled)}
            label={t('settings.desktop.autostart.title')}
            description={t('settings.desktop.autostart.body')}
          />
        ) : null}

        <Switch
          testId="desktop-start-minimized"
          checked={settings?.startMinimized ?? false}
          disabled={busy !== null || settings === null}
          onChange={(startMinimized) => void updateSettings({ startMinimized })}
          label={t('settings.desktop.startMinimized.title')}
          description={t('settings.desktop.startMinimized.body')}
        />

        <Switch
          testId="desktop-close-to-tray"
          checked={settings?.closeToTray ?? true}
          disabled={busy !== null || settings === null}
          onChange={(closeToTray) => void updateSettings({ closeToTray })}
          label={t('settings.desktop.closeToTray.title')}
          description={t('settings.desktop.closeToTray.body')}
        />

        <ClientUpdateSettings />

        <p className="pt-1 text-xs leading-relaxed text-nx-muted">{t('settings.desktop.note')}</p>
      </div>
    </Card>
  );
}
