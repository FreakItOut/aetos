import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { FileReference } from '@nexus/sdk';
import { Button, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';
import { formatFileSize } from './timeFormat';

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
  const { e2ee } = useE2EE();
  const previewKind = filePreviewKind(reference.mime, reference.name);
  const imageTooLarge = reference.size > FILE_PREVIEW_MAX_BYTES;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
  useEffect(() => {
    if (previewKind !== 'image' || e2ee === null || imageTooLarge) return;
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
        setImageError(cause instanceof Error ? cause.message : 'Bildvorschau fehlgeschlagen.');
      })
      .finally(() => {
        if (!cancelled) setImageLoading(false);
      });
    return () => {
      cancelled = true;
      if (createdUrl !== null) URL.revokeObjectURL(createdUrl);
      setImageUrl(null);
    };
  }, [e2ee, previewKind, imageTooLarge, reference]);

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
      setError(cause instanceof Error ? cause.message : 'Download fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  }

  async function openPdfPreview(): Promise<void> {
    if (!e2ee) return;
    if (imageTooLarge) {
      setPdfError(`Vorschau nur bis ${formatFileSize(FILE_PREVIEW_MAX_BYTES)} — bitte herunterladen.`);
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
        setPdfError('Neues Tab wurde vom Browser blockiert. Bitte Popups erlauben.');
        return;
      }
      win.opener = null;
      // Genug Zeit für den PDF-Viewer; danach Blob-URL freigeben.
      setTimeout(() => URL.revokeObjectURL(url), 300_000);
    } catch (cause) {
      setPdfError(cause instanceof Error ? cause.message : 'PDF-Vorschau fehlgeschlagen.');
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
        `Textvorschau nur bis ${formatFileSize(TEXT_PREVIEW_MAX_BYTES)}. Bitte herunterladen.`,
      );
      return;
    }
    if (!e2ee) {
      setTextError('Vorschau nicht verfügbar.');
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
          `Textvorschau nur bis ${formatFileSize(TEXT_PREVIEW_MAX_BYTES)}. Bitte herunterladen.`,
        );
        return;
      }
      setTextContent(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    } catch (cause) {
      if (request !== textRequestRef.current) return;
      setTextError(cause instanceof Error ? cause.message : 'Vorschau fehlgeschlagen.');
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
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 bg-black/20 p-2.5">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/5 text-base">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-zinc-100" title={reference.name}>
            {reference.name}
          </p>
          <p className="truncate text-xs text-zinc-500">
            {formatFileSize(reference.size)}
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
              aria-label={`Vorschau von ${reference.name} in neuem Tab öffnen`}
              onClick={() => void openPdfPreview()}
            >
              {pdfBusy ? <Spinner /> : 'Vorschau'}
            </Button>
          ) : null}
          {previewKind === 'text' ? (
            <Button
              data-testid="file-preview-open"
              variant="ghost"
              type="button"
              className="px-2.5 py-1.5 text-xs"
              disabled={textLoading}
              aria-label={`Textvorschau von ${reference.name}`}
              aria-expanded={textOpen}
              onClick={() => void toggleTextPreview()}
            >
              {textLoading ? <Spinner /> : textOpen ? 'Vorschau schließen' : 'Vorschau'}
            </Button>
          ) : null}
          <Button
            data-testid="file-download"
            variant="ghost"
            type="button"
            className="px-2.5 py-1.5 text-xs"
            onClick={() => void download()}
            disabled={busy}
            aria-label={`${reference.name} herunterladen`}
          >
            {busy ? <Spinner /> : 'Download'}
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
              aria-label={`Bild vergrößern: ${reference.name}`}
              title="Vollbild öffnen"
              className="focus-ring block max-w-full rounded-lg"
            >
              <img
                src={imageUrl}
                alt={reference.name}
                loading="lazy"
                className="max-h-72 max-w-full rounded-lg object-contain transition hover:opacity-90"
              />
            </button>
          ) : null}
          {imageLoading ? (
            <p className="flex items-center gap-2 text-xs text-zinc-500">
              <Spinner /> Bildvorschau wird geladen …
            </p>
          ) : null}
          {imageTooLarge ? (
            <p className="text-xs text-zinc-500">
              Vorschau nur bis {formatFileSize(FILE_PREVIEW_MAX_BYTES)} — bitte herunterladen.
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
          aria-label={`Textvorschau: ${reference.name}`}
          data-testid="file-text-preview"
          className="mt-1 rounded-lg border border-white/10 bg-black/30 p-2"
        >
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-zinc-300">Textvorschau</span>
            <button
              type="button"
              onClick={cancelTextPreview}
              aria-label="Textvorschau schließen"
              className="focus-ring rounded px-1 text-xs text-zinc-400 hover:text-zinc-200"
            >
              ✕
            </button>
          </div>
          {textLoading ? (
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <Spinner /> Wird geladen …
              <button
                type="button"
                onClick={cancelTextPreview}
                className="focus-ring rounded px-1 text-indigo-300 underline underline-offset-2 hover:text-indigo-200"
              >
                Abbrechen
              </button>
            </div>
          ) : textError !== null ? (
            <p role="alert" className="text-xs text-rose-300">
              {textError}
            </p>
          ) : (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-300">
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
              aria-label={`Bildvorschau: ${reference.name}`}
              className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
              onClick={closeLightbox}
            >
              <div
                className="flex max-h-full max-w-5xl flex-col gap-2"
                onClick={(event) => event.stopPropagation()}
              >
                <img
                  src={imageUrl}
                  alt={reference.name}
                  className="max-h-[80vh] max-w-full rounded-lg object-contain"
                />
                <div className="flex items-center justify-between gap-3">
                  <span className="truncate text-xs text-zinc-300">{reference.name}</span>
                  <button
                    ref={closeButtonRef}
                    type="button"
                    data-testid="file-lightbox-close"
                    onClick={closeLightbox}
                    aria-label="Bildvorschau schließen"
                    className="focus-ring rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-zinc-100 transition hover:bg-white/10"
                  >
                    Schließen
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
