import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FileReference } from '@nexus/sdk';
import { Button, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';
import { usePreferences } from '../lib/preferences';
import { formatFileSize } from './timeFormat';
import { useI18n } from '../i18n/I18nProvider';

/** Obergrenze für Bild-/PDF-Vorschauen (entschlüsselte Bytes im Speicher). */
export const FILE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
/** Obergrenze für Textvorschauen (Inhalt wird inline gerendert). */
export const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

export type FilePreviewKind = 'image' | 'pdf' | 'text' | 'none';

/** Vorschautyp anhand MIME-Typ und Dateiendung (ohne neue API). */
export function filePreviewKind(mime: string, name: string): FilePreviewKind {
  const type = mime.trim().toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (
    type.startsWith('text/') ||
    /\.(txt|md|markdown|log|csv|tsv|json|xml|ya?ml|toml|ini|tsx?|jsx?|css|html?)$/i.test(name)
  ) {
    return 'text';
  }
  return 'none';
}

/** Verschlüsselte Datei-Karte: Inline-Bild, Vorschau für PDF/Text, Download. */
export function FileAttachment({ reference }: { reference: FileReference }): ReactNode {
  const { language, t } = useI18n();
  const { e2ee } = useE2EE();
  const preferences = usePreferences();
  const autoLoadImages = preferences.chat.autoLoadImages;
  const previewKind = filePreviewKind(reference.mime, reference.name);
  const imageTooLarge = reference.size > FILE_PREVIEW_MAX_BYTES;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [imageRequested, setImageRequested] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  const [textOpen, setTextOpen] = useState(false);
  const [textLoading, setTextLoading] = useState(false);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const textRequestRef = useRef(0);

  // Bilder inline laden (begrenzt); Blob-URL beim Unmount wieder freigeben.
  // „Bilder automatisch laden" aus → erst nach explizitem Klick entschlüsseln.
  useEffect(() => {
    if (previewKind !== 'image' || e2ee === null || imageTooLarge) return;
    if (!autoLoadImages && !imageRequested) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    setImageLoading(true);
    setImageError(null);
    void e2ee
      .downloadFile(reference)
      .then((bytes) => {
        if (cancelled) return;
        const blob = new Blob([toBlobPart(bytes)], {
          type: reference.mime || 'application/octet-stream',
        });
        createdUrl = URL.createObjectURL(blob);
        setImageUrl(createdUrl);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setImageError(cause instanceof Error ? cause.message : t('file.error.image'));
      })
      .finally(() => {
        if (!cancelled) setImageLoading(false);
      });
    return () => {
      cancelled = true;
      if (createdUrl !== null) URL.revokeObjectURL(createdUrl);
      setImageUrl(null);
    };
  }, [e2ee, previewKind, imageTooLarge, reference, autoLoadImages, imageRequested]);

  // Escape schließt die Bildvorschau (role=dialog nur hier).
  useEffect(() => {
    if (!lightboxOpen) return;
    closeButtonRef.current?.focus();
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeLightbox();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

  function openLightbox(): void {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : triggerRef.current;
    setLightboxOpen(true);
  }

  function closeLightbox(): void {
    setLightboxOpen(false);
    const previous = previousFocusRef.current;
    previousFocusRef.current = null;
    // Fokus nach dem Schließen zurück auf den Auslöser.
    if (previous !== null && previous.isConnected) previous.focus();
  }

  async function download(): Promise<void> {
    if (!e2ee) return;
    setBusy(true);
    setError(null);
    try {
      const bytes = await e2ee.downloadFile(reference);
      const blob = new Blob([toBlobPart(bytes)], { type: reference.mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = reference.name || 'datei';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('file.error.download'));
    } finally {
      setBusy(false);
    }
  }

  async function openPdfPreview(): Promise<void> {
    if (!e2ee) return;
    if (imageTooLarge) {
      setPdfError(
        t('file.tooLargePreview', {
          size: formatFileSize(FILE_PREVIEW_MAX_BYTES, language),
        }),
      );
      return;
    }
    setPdfBusy(true);
    setPdfError(null);
    try {
      const bytes = await e2ee.downloadFile(reference);
      const blob = new Blob([toBlobPart(bytes)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank');
      if (win === null) {
        URL.revokeObjectURL(url);
        setPdfError(t('file.error.popup'));
        return;
      }
      win.opener = null;
      // Genug Zeit für den PDF-Viewer; danach Blob-URL freigeben.
      setTimeout(() => URL.revokeObjectURL(url), 300_000);
    } catch (cause) {
      setPdfError(cause instanceof Error ? cause.message : t('file.error.pdf'));
    } finally {
      setPdfBusy(false);
    }
  }

  async function toggleTextPreview(): Promise<void> {
    if (textOpen) {
      cancelTextPreview();
      return;
    }
    setTextOpen(true);
    if (textContent !== null) return;
    if (reference.size > TEXT_PREVIEW_MAX_BYTES) {
      setTextError(
        t('file.tooLargePreview', {
          size: formatFileSize(TEXT_PREVIEW_MAX_BYTES, language),
        }),
      );
      return;
    }
    if (!e2ee) {
      setTextError(t('file.error.unavailable'));
      return;
    }
    const request = ++textRequestRef.current;
    setTextLoading(true);
    setTextError(null);
    try {
      const bytes = await e2ee.downloadFile(reference);
      if (request !== textRequestRef.current) return;
      if (bytes.byteLength > TEXT_PREVIEW_MAX_BYTES) {
        setTextError(
          t('file.tooLargePreview', {
            size: formatFileSize(TEXT_PREVIEW_MAX_BYTES, language),
          }),
        );
        return;
      }
      setTextContent(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    } catch (cause) {
      if (request !== textRequestRef.current) return;
      setTextError(cause instanceof Error ? cause.message : t('file.error.text'));
    } finally {
      if (request === textRequestRef.current) setTextLoading(false);
    }
  }

  function cancelTextPreview(): void {
    textRequestRef.current += 1;
    setTextLoading(false);
    setTextOpen(false);
    setTextError(null);
  }

  const icon = previewKind === 'image' ? '🖼️' : previewKind === 'none' ? '📎' : '📄';
  const previewError = pdfError ?? imageError;

  return (
    <div
      className="mt-1"
      onKeyDown={(event) => {
        // Escape schließt die inline geöffnete Textvorschau (Fokus bleibt im Block).
        if (event.key === 'Escape' && textOpen) {
          event.preventDefault();
          event.stopPropagation();
          cancelTextPreview();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-nx-border bg-nx-surface-2/60 p-2.5">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-nx-surface-2 text-base">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-nx-text" title={reference.name}>
            {reference.name}
          </p>
          <p className="truncate text-xs text-nx-faint">
            {formatFileSize(reference.size, language)}
            {reference.mime ? ` · ${reference.mime}` : ''}
          </p>
          {error ? <p className="text-xs text-rose-300">{error}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {previewKind === 'pdf' ? (
            <Button
              data-testid="file-preview-open"
              variant="ghost"
              type="button"
              className="px-2.5 py-1.5 text-xs"
              disabled={pdfBusy}
              aria-label={t('file.previewPdfAria', { name: reference.name })}
              onClick={() => void openPdfPreview()}
            >
              {pdfBusy ? <Spinner /> : t('common.preview')}
            </Button>
          ) : null}
          {previewKind === 'text' ? (
            <Button
              data-testid="file-preview-open"
              variant="ghost"
              type="button"
              className="px-2.5 py-1.5 text-xs"
              disabled={textLoading}
              aria-label={t('file.previewTextAria', { name: reference.name })}
              aria-expanded={textOpen}
              onClick={() => void toggleTextPreview()}
            >
              {textLoading ? (
                <Spinner />
              ) : textOpen ? (
                t('common.previewClose')
              ) : (
                t('common.preview')
              )}
            </Button>
          ) : null}
          <Button
            data-testid="file-download"
            variant="ghost"
            type="button"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => void download()}
            disabled={busy}
            aria-label={t('file.downloadAria', { name: reference.name })}
          >
            {busy ? <Spinner /> : t('common.download')}
          </Button>
        </div>
      </div>

      {previewKind === 'image' ? (
        <div className="mt-1">
          {imageUrl !== null ? (
            <button
              ref={triggerRef}
              type="button"
              data-testid="file-image-preview"
              onClick={openLightbox}
              aria-label={t('file.imageZoom', { name: reference.name })}
              title={t('file.openFullscreen')}
              className="focus-ring block max-w-full rounded-lg"
            >
              <img
                src={imageUrl}
                alt={t('file.imageAlt', { name: reference.name })}
                loading="lazy"
                className="max-h-72 max-w-full rounded-lg object-contain transition hover:opacity-90"
              />
            </button>
          ) : !autoLoadImages && !imageRequested && !imageTooLarge ? (
            <div
              data-testid="file-image-placeholder"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-nx-border bg-nx-surface-2/50 px-3 py-2"
            >
              <span className="text-xs leading-relaxed text-nx-muted">
                {t('file.autoLoadOff')}
              </span>
              <Button
                data-testid="file-image-load"
                variant="ghost"
                type="button"
                className="px-2.5 py-1.5 text-xs"
                onClick={() => setImageRequested(true)}
              >
                {t('file.loadImage')}
              </Button>
            </div>
          ) : null}
          {imageLoading ? (
            <p className="flex items-center gap-2 text-xs text-nx-faint">
              <Spinner /> {t('file.loadingImage')}
            </p>
          ) : null}
          {imageTooLarge ? (
            <p className="text-xs text-nx-faint">
              {t('file.tooLargePreview', {
                size: formatFileSize(FILE_PREVIEW_MAX_BYTES, language),
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {previewError !== null ? (
        <p role="alert" className="mt-1 text-xs text-rose-300">
          {previewError}
        </p>
      ) : null}

      {textOpen ? (
        <div
          role="region"
          aria-label={t('file.textPreviewAria', { name: reference.name })}
          data-testid="file-text-preview"
          className="mt-1 rounded-lg border border-nx-border bg-nx-surface-2/60 p-2"
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-nx-text/90">
              {t('file.textPreview')}
            </span>
            <button
              type="button"
              onClick={cancelTextPreview}
              aria-label={t('file.textPreviewClose')}
              className="focus-ring rounded px-1 text-xs text-nx-muted hover:text-nx-text"
            >
              ✕
            </button>
          </div>
          {textLoading ? (
            <div className="flex items-center gap-2 text-xs text-nx-muted">
              <Spinner /> {t('file.loading')}
              <button
                type="button"
                onClick={cancelTextPreview}
                className="focus-ring rounded px-1 text-nx-accent underline underline-offset-2 hover:brightness-110"
              >
                {t('common.cancel')}
              </button>
            </div>
          ) : textError !== null ? (
            <p role="alert" className="text-xs text-rose-300">
              {textError}
            </p>
          ) : (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-nx-text/90">
              {textContent}
            </pre>
          )}
        </div>
      ) : null}

      {lightboxOpen && imageUrl !== null
        ? createPortal(
            <div
              data-testid="file-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label={t('file.imagePreviewAria', { name: reference.name })}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
              onClick={closeLightbox}
            >
              <div
                className="flex max-h-full max-w-5xl flex-col gap-2"
                onClick={(event) => event.stopPropagation()}
              >
                <img
                  src={imageUrl}
                  alt={t('file.imageAlt', { name: reference.name })}
                  className="max-h-[80vh] max-w-full rounded-lg object-contain"
                />
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-xs text-nx-text/90">{reference.name}</span>
                  <button
                    ref={closeButtonRef}
                    type="button"
                    data-testid="file-lightbox-close"
                    onClick={closeLightbox}
                    aria-label={t('file.imagePreviewClose')}
                    className="focus-ring rounded-lg border border-nx-border bg-nx-surface-2 px-3 py-1.5 text-xs text-nx-text transition hover:bg-nx-surface-3"
                  >
                    {t('common.close')}
                  </button>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function toBlobPart(bytes: Uint8Array): BlobPart {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}
