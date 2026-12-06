import { useEffect, useState, type ReactNode } from 'react';
import { toDataURL } from 'qrcode';
import type { CreatedConversationInvite } from '@nexus/protocol';
import { Alert, Button, Spinner } from '../components/ui';
import { CloseIcon, CopyIcon, CheckIcon, ClockIcon } from '../components/icons';
import { apiClient } from '../lib/client';
import { useI18n } from '../i18n/I18nProvider';
import { formatInviteExpiry, inviteLinkFor } from '../lib/inviteLink';

/**
 * Einladungslink-Dialog (nur Admins).
 *
 * Der Server liefert den Klartext-Code **nur einmal** (bei der Erstellung);
 * die Liste zeigt ihn nicht erneut. Deshalb wird der Link hier direkt nach
 * dem Anlegen kopierbar und als QR-Code dargestellt.
 */
export function InviteLinkDialog({
  conversationId,
  onClose,
}: {
  conversationId: string;
  onClose: () => void;
}): ReactNode {
  const { language, t } = useI18n();
  const [invite, setInvite] = useState<CreatedConversationInvite | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setError(null);
    void (async () => {
      try {
        const created = await apiClient.createConversationInvite(conversationId);
        if (cancelled) return;
        setInvite(created);
        if (created.code !== null) {
          try {
            const url = await toDataURL(inviteLinkFor(created.code), {
              errorCorrectionLevel: 'M',
              margin: 1,
              width: 240,
              color: { dark: '#18181b', light: '#ffffff' },
            });
            if (!cancelled) setQrDataUrl(url);
          } catch {
            // QR ist Komfort; der Link bleibt nutzbar.
          }
        }
      } catch (cause) {
        if (!cancelled) {
          setError(
            cause instanceof Error ? cause.message : t('invite.error.create'),
          );
        }
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId, t]);

  const link = invite?.code != null ? inviteLinkFor(invite.code) : null;

  async function copyLink(): Promise<void> {
    if (link === null) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blockiert (Preview/Sandbox): Auswahl bleibt manuell möglich.
      setError(t('invite.error.copy'));
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-nx-overlay p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t('invite.title')}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="nx-card w-full max-w-md p-5">
        <header className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-nx-text">{t('invite.title')}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="focus-ring grid size-10 place-items-center rounded-[var(--nx-radius-control)] text-nx-muted hover:bg-nx-surface-2 hover:text-nx-text"
          >
            <CloseIcon size={17} />
          </button>
        </header>

        {busy ? (
          <div className="flex justify-center py-8 text-nx-muted">
            <Spinner />
          </div>
        ) : error !== null ? (
          <Alert>{error}</Alert>
        ) : invite !== null && link !== null ? (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-nx-muted">{t('invite.hint')}</p>

            <div className="flex items-center gap-2 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 p-2">
              <input
                readOnly
                data-testid="invite-link"
                value={link}
                onFocus={(event) => event.target.select()}
                className="nx-input focus-ring min-w-0 flex-1 text-xs"
                aria-label={t('invite.linkAria')}
              />
              <Button
                variant="ghost"
                data-testid="invite-copy"
                className="shrink-0 px-2.5 py-1 text-xs"
                onClick={() => void copyLink()}
              >
                {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                {copied ? t('common.copied') : t('common.copy')}
              </Button>
            </div>

            {qrDataUrl !== null ? (
              <div className="flex flex-col items-center gap-1">
                <img
                  src={qrDataUrl}
                  alt={t('invite.qrAlt')}
                  className="size-40 rounded-lg border border-nx-border bg-white p-1.5"
                />
                <p className="text-[11px] text-nx-faint">{t('invite.qrHint')}</p>
              </div>
            ) : null}

            <p className="flex items-center gap-1.5 text-xs text-nx-muted">
              <ClockIcon size={13} />
              {t('invite.expires', {
                when: formatInviteExpiry(invite.expiresAt, new Date(), language),
              })}
            </p>
            <p className="text-[11px] leading-relaxed text-nx-faint">
              {t('invite.reusable')}
            </p>
          </div>
        ) : null}

        <div className="mt-4 flex justify-end">
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
