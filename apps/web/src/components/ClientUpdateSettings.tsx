import { useEffect, useState, type ReactNode } from 'react';
import type { Update } from '@tauri-apps/plugin-updater';
import { version as APP_VERSION } from '../../package.json';
import { Alert, Button } from './ui';
import { useT } from '../i18n/I18nProvider';
import { isDesktopClient } from '../lib/desktopSettings';

type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'confirming'
  | 'installing'
  | 'done'
  | 'error';

type UpdateError = {
  kind: 'check' | 'install';
  detail: string | null;
};

function errorDetail(cause: unknown): string | null {
  if (cause instanceof Error && cause.message.trim() !== '') return cause.message.trim();
  return null;
}

/**
 * „Nach Updates suchen“ für den installierten Desktop-Client.
 *
 * Nur in der Tauri-WebView gerendert; der Browser/Web-Build sieht nichts davon.
 * Die Updater- und Prozess-Plugins werden erst bei Bedarf dynamisch geladen,
 * damit der Web-Bundle klein bleibt. Installation und Neustart passieren erst
 * nach ausdrücklicher Bestätigung – kein stilles Apply.
 */
export function ClientUpdateSettings(): ReactNode {
  if (!isDesktopClient()) return null;
  return <ClientUpdateSettingsContent />;
}

function ClientUpdateSettingsContent(): ReactNode {
  const t = useT();
  const [version, setVersion] = useState(APP_VERSION);
  const [phase, setPhase] = useState<UpdatePhase>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [error, setError] = useState<UpdateError | null>(null);
  const [percent, setPercent] = useState(0);
  const [progressStage, setProgressStage] = useState<'downloading' | 'restarting'>('downloading');

  // Echte App-Version aus Tauri, mit Build-Version als Fallback (z. B. ältere
  // Shell ohne App-Command). Nur in der Desktop-App aufgerufen.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const next = await getVersion();
        if (!cancelled && typeof next === 'string' && next.trim() !== '') {
          setVersion(next.trim());
        }
      } catch {
        // Fallback bleibt die Version aus package.json.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function checkForUpdate(): Promise<void> {
    if (phase === 'checking' || phase === 'confirming' || phase === 'installing') return;
    setPhase('checking');
    setError(null);
    setUpdate(null);
    setPercent(0);
    try {
      const { check } = await import('@tauri-apps/plugin-updater');
      const result = await check();
      setUpdate(result);
      setPhase(result === null ? 'current' : 'available');
    } catch (cause) {
      setUpdate(null);
      setError({ kind: 'check', detail: errorDetail(cause) });
      setPhase('error');
    }
  }

  async function installUpdate(): Promise<void> {
    if (update === null) return;
    setPhase('installing');
    setError(null);
    setPercent(0);
    setProgressStage('downloading');
    try {
      let total = 0;
      let received = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
          received = 0;
          setProgressStage('downloading');
        } else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          if (total > 0) {
            setPercent(Math.min(99, Math.round((received / total) * 100)));
          }
        } else {
          setPercent(100);
          setProgressStage('restarting');
        }
      });
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
      setPhase('done');
    } catch (cause) {
      setError({ kind: 'install', detail: errorDetail(cause) });
      setPhase('error');
    }
  }

  const showUpdate = update !== null && (phase === 'available' || phase === 'confirming' || phase === 'installing');

  return (
    <section
      data-testid="client-update"
      aria-labelledby="client-update-title"
      className="space-y-3 border-t border-nx-border pt-3"
    >
      <div>
        <h3 id="client-update-title" className="text-sm font-medium text-nx-text">
          {t('settings.desktop.update.title')}
        </h3>
        <p className="mt-0.5 text-xs leading-relaxed text-nx-muted">
          {t('settings.desktop.update.description')}
        </p>
      </div>

      <p className="text-xs text-nx-muted">
        {t('settings.desktop.update.versionLabel')}:{' '}
        <strong data-testid="client-update-version" className="font-mono text-nx-text">
          {version}
        </strong>
      </p>

      <div
        data-testid="client-update-status"
        aria-live="polite"
        aria-busy={phase === 'checking'}
        className="space-y-2"
      >
        {phase === 'checking' ? (
          <p data-testid="client-update-checking" className="text-xs text-nx-muted">
            {t('settings.desktop.update.checking')}
          </p>
        ) : null}

        {phase === 'current' ? (
          <Alert tone="success">{t('settings.desktop.update.current')}</Alert>
        ) : null}

        {showUpdate && update !== null ? (
          <>
            <Alert tone="info">
              {t('settings.desktop.update.available')}{' '}
              <strong data-testid="client-update-available-version">{update.version}</strong>
            </Alert>
            {update.body ? (
              <p
                data-testid="client-update-notes"
                className="whitespace-pre-line text-xs leading-relaxed text-nx-muted"
              >
                {update.body}
              </p>
            ) : null}
          </>
        ) : null}

        {phase === 'installing' ? (
          <div data-testid="client-update-progress" className="space-y-1.5">
            <p className="text-xs text-nx-muted">
              {progressStage === 'restarting'
                ? t('settings.desktop.update.restarting')
                : t('settings.desktop.update.installing')}
            </p>
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={t('settings.desktop.update.progressAria')}
              className="h-2 w-full overflow-hidden rounded-full border border-nx-border bg-nx-surface-2"
            >
              <div
                className="h-full rounded-full bg-nx-accent transition-[width] duration-200"
                style={{ width: `${percent}%` }}
              />
            </div>
            <p className="text-xs tabular-nums text-nx-faint">
              {t('settings.desktop.update.progress', { percent })}
            </p>
          </div>
        ) : null}

        {phase === 'done' ? (
          <div data-testid="client-update-done">
            <Alert tone="success">{t('settings.desktop.update.done')}</Alert>
          </div>
        ) : null}

        {phase === 'error' && error !== null ? (
          <div data-testid="client-update-error">
            <Alert>
              {t(
                error.kind === 'check'
                  ? 'settings.desktop.update.error.check'
                  : 'settings.desktop.update.error.install',
              )}
              {error.detail !== null ? ` (${error.detail})` : ''}
            </Alert>
          </div>
        ) : null}

        {phase === 'confirming' ? (
          <div data-testid="client-update-confirm-box" className="space-y-2">
            <Alert tone="info">{t('settings.desktop.update.confirm')}</Alert>
            <div className="flex flex-wrap gap-2">
              <Button
                data-testid="client-update-cancel"
                variant="ghost"
                onClick={() => setPhase('available')}
              >
                {t('common.cancel')}
              </Button>
              <Button
                data-testid="client-update-confirm"
                onClick={() => void installUpdate()}
              >
                {t('settings.desktop.update.confirmAction')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          data-testid="client-update-check"
          variant="ghost"
          pending={phase === 'checking'}
          disabled={phase === 'confirming' || phase === 'installing'}
          onClick={() => void checkForUpdate()}
        >
          {t('settings.desktop.update.check')}
        </Button>
        {phase === 'available' && update !== null ? (
          <Button data-testid="client-update-install" onClick={() => setPhase('confirming')}>
            {t('settings.desktop.update.install')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
