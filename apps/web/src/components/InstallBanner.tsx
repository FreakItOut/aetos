import type { ReactNode } from 'react';
import { Button } from './ui';
import { BrandMark, CloseIcon } from './icons';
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
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl border border-nx-border bg-nx-surface/95 px-3 py-2.5 text-nx-text shadow-[var(--nx-shadow-pop)] backdrop-blur"
    >
      <BrandMark size={34} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">
          {t('install.title', { brand: t('brand.name') })}
        </p>
        <p className="text-[11px] leading-snug text-nx-muted">{t('install.body')}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button className="px-2.5 py-1.5 text-xs" onClick={() => void install()}>
          {t('install.action')}
        </Button>
        <Button
          variant="subtle"
          className="nx-btn-icon"
          aria-label={t('install.dismiss')}
          title={t('install.dismissTitle')}
          onClick={dismiss}
        >
          <CloseIcon size={16} />
        </Button>
      </div>
    </div>
  );
}
