import type { ReactNode } from 'react';
import { Button } from './ui';
import { useInstallPrompt } from '../lib/pwa';
import { useT } from '../i18n/I18nProvider';

/**
 * Dezenter Installationshinweis unter `beforeinstallprompt`.
 * Nicht auf Desktop-App (Tauri), nicht in Dev, nicht nach Dismiss.
 */
export function InstallBanner(): ReactNode {
  const t = useT();
  const { available, install, dismiss } = useInstallPrompt();
  if (!available) return null;

  return (
    <div
      data-testid="install-banner"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/95 px-3 py-2.5 text-zinc-100 shadow-2xl shadow-black/50 backdrop-blur"
    >
      <div
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-xl bg-indigo-500/20 text-sm font-bold text-indigo-200 ring-1 ring-indigo-400/20"
      >
        N
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{t('install.title')}</p>
        <p className="text-[11px] leading-snug text-zinc-400">{t('install.body')}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button className="px-2.5 py-1.5 text-xs" onClick={() => void install()}>
          {t('install.action')}
        </Button>
        <Button
          variant="subtle"
          className="px-2 py-1 text-xs"
          aria-label={t('install.dismiss')}
          title={t('install.dismissTitle')}
          onClick={dismiss}
        >
          ✕
        </Button>
      </div>
    </div>
  );
}
