import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from '../components/ui';
import { ArrowDownIcon, ArrowUpIcon, CloseIcon, InfoIcon, SearchIcon } from '../components/icons';
import { useT } from '../i18n/I18nProvider';

/**
 * Suche im geladenen Verlauf: Trefferzähler („3 von 12"), Pfeile zum
 * Springen, Escape schließt. Keine Server-/Volltextsuche.
 */
export function MessageSearchBar({
  query,
  total,
  currentIndex,
  onChange,
  onPrev,
  onNext,
  onClose,
}: {
  query: string;
  total: number;
  /** 0-basiert; nur gültig, wenn `total > 0`. */
  currentIndex: number;
  onChange: (value: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}): ReactNode {
  const t = useT();
  const safeIndex = total === 0 ? 0 : Math.min(Math.max(currentIndex, 0), total - 1);
  const counter =
    total === 0
      ? t('search.noHits')
      : t('search.count', { current: safeIndex + 1, total });
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Ctrl/Cmd+K fokussiert die (bereits geöffnete) Nachrichtensuche.
  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) onPrev();
      else onNext();
    }
  }

  return (
    <div
      data-testid="message-search"
      className="flex items-center gap-1.5 border-b border-nx-border bg-nx-surface/80 px-2 py-2 backdrop-blur sm:px-3"
    >
      <span aria-hidden className="shrink-0 pl-1 text-nx-muted">
        <SearchIcon size={15} />
      </span>
      <span
        className="shrink-0 text-nx-faint"
        title={t('search.filtersHelp')}
        aria-label={t('search.filtersHelp')}
        role="img"
      >
        <InfoIcon size={14} />
      </span>
      <input
        ref={inputRef}
        data-testid="message-search-input"
        type="search"
        value={query}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t('search.placeholder')}
        aria-label={t('search.aria')}
        autoFocus
        className="nx-input focus-ring h-9 min-h-9 min-w-0 flex-1 py-1"
      />
      <span
        data-testid="message-search-count"
        aria-live="polite"
        className="shrink-0 px-1 text-[11px] tabular-nums text-nx-muted"
      >
        {counter}
      </span>
      <Button
        data-testid="message-search-prev"
        variant="subtle"
        className="nx-btn-icon"
        aria-label={t('search.prev')}
        title={t('search.prevTitle')}
        disabled={total === 0}
        onClick={onPrev}
      >
        <ArrowUpIcon size={16} />
      </Button>
      <Button
        data-testid="message-search-next"
        variant="subtle"
        className="nx-btn-icon"
        aria-label={t('search.next')}
        title={t('search.nextTitle')}
        disabled={total === 0}
        onClick={onNext}
      >
        <ArrowDownIcon size={16} />
      </Button>
      <Button
        data-testid="message-search-close"
        variant="subtle"
        className="nx-btn-icon"
        aria-label={t('search.close')}
        title={t('search.closeTitle')}
        onClick={onClose}
      >
        <CloseIcon size={16} />
      </Button>
    </div>
  );
}
