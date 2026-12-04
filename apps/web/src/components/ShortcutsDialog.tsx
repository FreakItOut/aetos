import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './ui';
import { CloseIcon } from './icons';
import { useT } from '../i18n/I18nProvider';

const SHORTCUTS = [
  { keys: '?', labelKey: 'shortcuts.help' },
  { keys: 'Ctrl/Cmd + K', labelKey: 'shortcuts.search' },
  { keys: 'Ctrl/Cmd + Shift + F', labelKey: 'shortcuts.globalSearch' },
  { keys: 'Enter', labelKey: 'shortcuts.send' },
  { keys: 'Shift + Enter', labelKey: 'shortcuts.newline' },
  { keys: 'Esc', labelKey: 'shortcuts.escape' },
] as const;

export function ShortcutsDialog({ onClose }: { onClose: () => void }): ReactNode {
  const t = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const focusables = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button, [href], [tabindex]:not([tabindex="-1"])',
      );
      if (focusables === undefined || focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        data-testid="shortcuts-dialog"
        className="nx-card w-full max-w-md p-5"
      >
        <header className="mb-4 flex items-center justify-between gap-3">
          <div>
            <h2 id="shortcuts-title" className="text-[15px] font-semibold text-nx-text">
              {t('shortcuts.title')}
            </h2>
            <p className="mt-0.5 text-xs text-nx-muted">{t('shortcuts.subtitle')}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t('shortcuts.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        <dl className="space-y-2">
          {SHORTCUTS.map((shortcut) => (
            <div
              key={shortcut.keys}
              className="flex items-center justify-between gap-3 rounded-lg border border-nx-border bg-nx-surface-2 px-3 py-2"
            >
              <dt className="text-sm text-nx-text">{t(shortcut.labelKey)}</dt>
              <dd className="shrink-0 font-mono text-[11px] text-nx-muted">
                <kbd className="rounded border border-nx-border bg-nx-surface-3 px-1.5 py-0.5">
                  {shortcut.keys}
                </kbd>
              </dd>
            </div>
          ))}
        </dl>

        <p className="mt-3 rounded-lg border border-nx-accent-border bg-nx-accent-soft px-3 py-2 text-xs leading-relaxed text-nx-text/90">
          {t('shortcuts.touch')}
        </p>

        <div className="mt-4 flex justify-end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
