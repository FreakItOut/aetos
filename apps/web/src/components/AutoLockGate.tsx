import type { ReactNode } from 'react';
import { useAutoLock } from '../lib/autoLock';
import { useT } from '../i18n/I18nProvider';
import { CloseIcon, LockIcon } from './icons';

/**
 * Kopfstellen-Instanz des Auto-Locks: liegt über allen Routen (innerhalb des
 * E2EE-Providers), damit die Sperre auch auf Einstellungen/Directory greift.
 * Zeigt den dezenten Hinweis „Automatisch gesperrt".
 */
export function AutoLockGate(): ReactNode {
  const t = useT();
  const { notice, dismissNotice } = useAutoLock();

  if (!notice) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[60] flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        data-testid="auto-lock-toast"
        className="pointer-events-auto flex items-center gap-2.5 rounded-full border border-nx-border bg-nx-surface-2 px-3.5 py-2 text-sm text-nx-text shadow-lg"
      >
        <LockIcon size={15} />
        <span>{t('e2ee.autoLock.notice')}</span>
        <button
          type="button"
          onClick={dismissNotice}
          aria-label={t('common.close')}
          className="focus-ring rounded-full p-0.5 text-nx-muted transition-colors hover:text-nx-text"
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );
}
