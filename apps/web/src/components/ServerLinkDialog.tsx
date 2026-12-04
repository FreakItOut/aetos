import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Button } from './ui';
import {
  cancelPendingServerLink,
  confirmPendingServerLink,
  getPendingServerLink,
  SERVER_LINK_EVENT,
  type ServerLinkPayload,
} from '../lib/deep-link';
import { displayServerUrl } from '../lib/server-url';
import { useT } from '../i18n/I18nProvider';

export interface ServerLinkDialogProps {
  /** Injizierbar für Tests; Default ist ein echter Seiten-Reload. */
  reload?: () => void;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Bestätigungsdialog für Serverwechsel per `nexus://server?url=…`.
 *
 * Der Deep-Link-Handler legt die URL nur als Vorschlag ab. Ohne expliziten
 * Klick auf „Wechseln" wird weder gespeichert noch neu geladen. Der Dialog
 * erscheint auch beim Kaltstart, wenn die Pending-URL vor dem Mount eintrifft.
 */
export function ServerLinkDialog({ reload }: ServerLinkDialogProps): ReactNode {
  const t = useT();
  const [pending, setPending] = useState<ServerLinkPayload | null>(() => getPendingServerLink());

  useEffect(() => {
    function onServerLink(event: Event): void {
      const detail = (event as CustomEvent<ServerLinkPayload>).detail;
      setPending(detail ?? getPendingServerLink());
    }

    // Falls der Vorschlag zwischen Initialstate und Effekt gesetzt wurde.
    setPending(getPendingServerLink());
    window.addEventListener(SERVER_LINK_EVENT, onServerLink);
    return () => window.removeEventListener(SERVER_LINK_EVENT, onServerLink);
  }, []);

  if (pending === null) return null;

  const currentUrl = displayServerUrl(pending.currentUrl);
  const nextUrl = displayServerUrl(pending.nextUrl);
  const nextHost = hostOf(nextUrl);

  function onConfirm(): void {
    confirmPendingServerLink(reload === undefined ? {} : { reload });
    setPending(null);
  }

  function onCancel(): void {
    cancelPendingServerLink();
    setPending(null);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm">
      <div
        data-testid="server-link-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="server-link-title"
        className="nx-card w-full max-w-md p-5"
      >
        <h2 id="server-link-title" className="text-[15px] font-semibold text-nx-text">
          {t('serverLink.title')}
        </h2>

        <dl className="mt-3 space-y-2 text-sm">
          <div>
            <dt className="nx-label">{t('serverLink.current')}</dt>
            <dd>
              <code
                data-testid="server-link-current"
                className="mt-1 block break-all rounded-md border border-nx-border bg-nx-surface-2 px-2 py-1 font-mono text-xs text-nx-muted"
              >
                {currentUrl}
              </code>
            </dd>
          </div>
          <div>
            <dt className="nx-label">{t('serverLink.new')}</dt>
            <dd>
              <code
                data-testid="server-link-next"
                className="mt-1 block break-all rounded-md border border-nx-accent-border bg-nx-accent-soft px-2 py-1 font-mono text-xs text-nx-text"
              >
                {nextUrl}
              </code>
            </dd>
          </div>
        </dl>

        <p className="mt-3 text-sm text-nx-muted">
          {t('serverLink.targetHost')}{' '}
          <strong className="break-all font-semibold text-nx-text">{nextHost}</strong>
        </p>

        <div className="mt-3">
          <Alert tone="info">{t('serverLink.warning')}</Alert>
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <Button data-testid="server-link-cancel" variant="ghost" onClick={onCancel}>
            {t('serverLink.cancel')}
          </Button>
          <Button data-testid="server-link-confirm" onClick={onConfirm}>
            {t('serverLink.confirm')}
          </Button>
        </div>
      </div>
    </div>
  );
}
