import { useState, type ReactNode } from 'react';
import { Alert, Button } from '../components/ui';
import { CloseIcon, DownloadIcon, LockIcon } from '../components/icons';
import { useI18n } from '../i18n/I18nProvider';
import {
  buildExport,
  downloadFile,
  type ExportFormat,
  type ExportRange,
  type ExportMember,
} from '../lib/exportChat';
import type { ChatMessageView } from './messageModel';

/** ISO-Datum (`YYYY-MM-DD`) → lokale Mitternacht, oder `null`. */
function parseDay(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) return null;
  const date = new Date(year, month - 1, day);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Export-Dialog: Zeitraum + Format, klarer Warnhinweis.
 *
 * Der Inhalt stammt aus dem bereits entschlüsselten Verlauf dieses Geräts;
 * es gibt **keinen** Server-Upload. Der Download läuft als Blob lokal.
 */
export function ExportDialog({
  title,
  conversationId,
  messages,
  members,
  onClose,
}: {
  title: string;
  conversationId: string;
  messages: readonly ChatMessageView[];
  members: readonly ExportMember[];
  onClose: () => void;
}): ReactNode {
  const { language, t } = useI18n();
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);

  function runExport(): void {
    const fromDate = from === '' ? null : parseDay(from);
    const toDate = to === '' ? null : parseDay(to);
    if (from !== '' && fromDate === null) {
      setError(t('export.error.range'));
      return;
    }
    if (to !== '' && toDate === null) {
      setError(t('export.error.range'));
      return;
    }
    if (fromDate !== null && toDate !== null && fromDate.getTime() > toDate.getTime()) {
      setError(t('export.error.rangeOrder'));
      return;
    }
    const range: ExportRange = { from: fromDate, to: toDate };
    const result = buildExport({
      format,
      title,
      conversationId,
      language,
      messages,
      members,
      range,
    });
    if (result.messageCount === 0) {
      setError(t('export.error.empty'));
      return;
    }
    setError(null);
    downloadFile(result);
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('export.title')}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card w-full max-w-md p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-nx-text">{t('export.title')}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        <div className="space-y-3">
          <p
            data-testid="export-warning"
            className="flex items-start gap-2 rounded-lg border border-nx-warning-border bg-nx-warning-soft px-2.5 py-2 text-xs leading-relaxed text-nx-warning"
          >
            <LockIcon size={14} />
            <span>{t('export.warning')}</span>
          </p>

          <div className="nx-segmented" role="group" aria-label={t('export.format')}>
            {(['markdown', 'txt'] as const).map((value) => (
              <button
                key={value}
                type="button"
                data-testid={`export-format-${value}`}
                aria-pressed={format === value}
                onClick={() => setFormat(value)}
                className={`nx-segment focus-ring ${format === value ? 'is-active' : ''}`}
              >
                {value === 'markdown' ? t('export.format.markdown') : t('export.format.txt')}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label className="block space-y-1.5">
              <span className="nx-label">{t('export.from')}</span>
              <input
                type="date"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className="nx-input focus-ring"
                aria-label={t('export.from')}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="nx-label">{t('export.to')}</span>
              <input
                type="date"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className="nx-input focus-ring"
                aria-label={t('export.to')}
              />
            </label>
          </div>
          <p className="text-[11px] text-nx-faint">{t('export.rangeHint')}</p>

          {error !== null ? <Alert>{error}</Alert> : null}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="button" data-testid="export-run" onClick={runExport}>
              <DownloadIcon size={14} />
              {t('export.run')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
