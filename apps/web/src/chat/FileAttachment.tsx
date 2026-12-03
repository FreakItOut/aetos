import { useState, type ReactNode } from 'react';
import type { FileReference } from '@nexus/sdk';
import { Button, Spinner } from '../components/ui';
import { useE2EE } from '../e2ee/E2EEProvider';
import { formatFileSize } from './timeFormat';

/** Verschlüsselte Datei-Karte: Name, Größe, Download → `downloadFile`. */
export function FileAttachment({ reference }: { reference: FileReference }): ReactNode {
  const { e2ee } = useE2EE();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="mt-1 flex items-center gap-3 rounded-lg border border-white/10 bg-black/20 p-2.5">
      <div className="grid size-9 shrink-0 place-items-center rounded-lg bg-white/5 text-base">📎</div>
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
      <Button variant="ghost" className="px-2.5 py-1.5 text-xs" onClick={() => void download()} disabled={busy}>
        {busy ? <Spinner /> : 'Download'}
      </Button>
    </div>
  );
}

function toBlobPart(bytes: Uint8Array): BlobPart {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}
