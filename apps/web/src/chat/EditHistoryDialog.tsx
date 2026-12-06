import { type ReactNode } from 'react';
import { Button } from '../components/ui';
import { CloseIcon, ClockIcon } from '../components/icons';
import { formatMessageTime } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageRevision } from '../lib/editHistory';

/**
 * Bearbeitungsverlauf einer Nachricht.
 *
 * Ehrliche Kennzeichnung: Der Server speichert **keine** Fassungshistorie.
 * Was hier steht, sind die letzten Fassungen, die dieses Gerät beim
 * Bearbeiten gesehen hat (`lib/editHistory.ts`) — deshalb der deutliche
 * Hinweis „nur lokal verfügbar".
 */
export function EditHistoryDialog({
  revisions,
  currentBody,
  onClose,
}: {
  /** Ältere bis neuere Fassung; die letzte ist der aktuelle Text. */
  revisions: MessageRevision[];
  currentBody: string | undefined;
  onClose: () => void;
}): ReactNode {
  const { language, t } = useI18n();
  // Neueste zuerst ist beim Lesen hilfreicher.
  const ordered = [...revisions].reverse();
  const latestBody = revisions[revisions.length - 1]?.body ?? currentBody ?? '';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('editHistory.title')}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card flex max-h-[80vh] w-full max-w-md flex-col p-5">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-nx-text">{t('editHistory.title')}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        <p
          data-testid="edit-history-local-only"
          className="mb-3 rounded-lg border border-nx-warning-border bg-nx-warning-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-nx-warning"
        >
          {t('editHistory.localOnly')}
        </p>

        {ordered.length === 0 ? (
          <p className="py-6 text-center text-xs text-nx-muted">{t('editHistory.empty')}</p>
        ) : (
          <ol className="min-h-0 flex-1 space-y-2 overflow-y-auto">
            {ordered.map((revision, index) => {
              const isCurrent = index === 0 && revision.body === latestBody;
              return (
                <li
                  key={`${revision.replacedAt}-${index}`}
                  data-testid="edit-history-version"
                  className={`rounded-lg border p-2.5 ${
                    isCurrent
                      ? 'border-nx-accent-border bg-nx-accent-soft'
                      : 'border-nx-border bg-nx-surface-2'
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-nx-faint">
                    <span className="font-medium">
                      {isCurrent ? t('editHistory.current') : t('editHistory.older')}
                    </span>
                    <span className="flex items-center gap-1 tabular-nums">
                      <ClockIcon size={10} />
                      {formatMessageTime(revision.replacedAt, language)}
                    </span>
                  </div>
                  <p className="text-sm break-words whitespace-pre-wrap text-nx-text">
                    {revision.body === '' ? t('editHistory.emptyBody') : revision.body}
                  </p>
                </li>
              );
            })}
          </ol>
        )}

        <div className="mt-4 flex justify-end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
