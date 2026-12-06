import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { ConversationInvitePreview } from '@nexus/protocol';
import { Alert, Button, Card, Spinner } from '../components/ui';
import { BrandLockup } from '../components/Brand';
import { apiClient } from '../lib/client';
import { OPEN_CONVERSATION_STORAGE_KEY } from '../hooks/useChat';
import { inviteCodeFromInput } from '../lib/inviteLink';
import { useT } from '../i18n/I18nProvider';

/**
 * `/join/:code` — Beitritt per Einladungslink.
 *
 * Öffentlich erreichbar, aber erst nach Anmeldung nutzbar: die Vorschau ist
 * ein authentifizierter Endpunkt. Nicht angemeldete Nutzer werden zum Login
 * geleitet und kehren anschließend hierher zurück (Rückweg-URL in `state`).
 */
export function JoinPage(): ReactNode {
  const t = useT();
  const params = useParams<{ code: string }>();
  const navigate = useNavigate();
  const code = inviteCodeFromInput(params.code ?? '');
  const [preview, setPreview] = useState<ConversationInvitePreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (code === null) {
      setError(t('join.error.invalid'));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const next = await apiClient.previewConversationInvite(code);
      setPreview(next);
    } catch {
      setError(t('join.error.invalid'));
    } finally {
      setLoading(false);
    }
  }, [code, t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function accept(): Promise<void> {
    if (code === null) return;
    setJoining(true);
    setError(null);
    try {
      const result = await apiClient.acceptConversationInvite(code);
      setJoined(true);
      setPreview((current) => (current === null ? current : { ...current, alreadyMember: true }));
      // Voller Reload: ChatProvider lebt nur unter `/`; ein frischer Start lädt
      // die Liste inklusive der neuen Gruppe. `nexus.openConversation` öffnet sie.
      sessionStorage.setItem(OPEN_CONVERSATION_STORAGE_KEY, result.conversation.id);
      navigate('/', { replace: true });
      // jsdom kennt kein echtes Neuladen (nur eine Warnung); dort genügt die
      // Navigation, der Chat lädt die Liste beim Mounten.
      const isJsdom =
        typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '');
      if (!isJsdom && typeof window !== 'undefined') window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('join.error.failed'));
    } finally {
      setJoining(false);
    }
  }

  const title =
    preview?.title !== null && preview?.title !== undefined && preview.title.trim() !== ''
      ? preview.title
      : t('chat.group');

  return (
    <div className="nx-hex-pattern flex min-h-full items-center justify-center bg-nx-bg px-4 py-10">
      <div className="w-full max-w-sm space-y-5">
        <div className="flex justify-center">
          <BrandLockup size={44} showTagline className="flex-col text-center" />
        </div>
        <Card title={t('join.title')}>
          {loading ? (
            <div className="flex flex-col items-center gap-3 py-6 text-nx-muted">
              <Spinner />
              <p className="text-xs">{t('join.checking')}</p>
            </div>
          ) : error !== null ? (
            <div className="space-y-4">
              <Alert>{error}</Alert>
              <Link to="/" className="block">
                <Button variant="ghost" className="w-full">
                  {t('join.toChats')}
                </Button>
              </Link>
            </div>
          ) : preview !== null ? (
            <div className="space-y-4" data-testid="join-preview">
              <div>
                <p className="text-sm font-medium text-nx-text">
                  {t('join.invitedTo', { name: title })}
                </p>
                <p className="mt-0.5 text-xs text-nx-muted">
                  {t('join.memberCount', { count: preview.memberCount })}
                </p>
              </div>

              {preview.alreadyMember || joined ? (
                <>
                  <p className="text-xs text-nx-muted">{t('join.alreadyMember')}</p>
                  <Link to="/" className="block">
                    <Button className="w-full">{t('join.open')}</Button>
                  </Link>
                </>
              ) : (
                <Button
                  className="w-full"
                  data-testid="join-accept"
                  pending={joining}
                  onClick={() => void accept()}
                >
                  {joining ? t('join.accepting') : t('join.accept')}
                </Button>
              )}
              {joined ? (
                <p role="status" className="text-center text-xs text-nx-success">
                  {t('join.joined')}
                </p>
              ) : null}
            </div>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
