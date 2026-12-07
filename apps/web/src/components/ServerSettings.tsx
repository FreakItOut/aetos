import { useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Card, Input } from './ui';
import {
  clearServerUrl,
  displayServerUrl,
  getServerUrl,
  getServerUrlSource,
  healthCheckUrl,
  normalizeServerUrl,
  setServerUrl,
  type ServerUrlSource,
} from '../lib/server-url';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

export type ServerSettingsVariant = 'login' | 'settings' | 'setup';

export interface ServerSettingsProps {
  variant?: ServerSettingsVariant;
  /**
   * Wird nach Speichern/Zurücksetzen aufgerufen. Default: Seite neu laden,
   * damit Auth-Zustand und API-Client sauber neu starten. Tests injizieren hier
   * einen Mock (jsdom erlaubt kein `location.reload`).
   */
  onChanged?: () => void;
}

type Feedback = { tone: 'error' | 'success' | 'info'; text: string };

const SOURCE_LABEL_KEYS: Record<ServerUrlSource, TranslationKey> = {
  stored: 'server.source.stored',
  build: 'server.source.build',
  'same-origin': 'server.source.sameOrigin',
};

function reloadPage(): void {
  if (typeof window !== 'undefined') window.location.reload();
}

/**
 * Panel für die Laufzeit-Server-URL.
 *
 * Auf der Login-Seite als dezenter „Server"-Link, in den Einstellungen direkt
 * sichtbar, als Sperrseite (`setup`) von Anfang an offen und ohne
 * Zurücksetzen/Schließen. Gemeinsame Logik: validieren, Health-Check,
 * speichern, zurücksetzen.
 */
export function ServerSettings({ variant = 'login', onChanged }: ServerSettingsProps): ReactNode {
  const t = useT();
  const [open, setOpen] = useState(variant !== 'login');
  // Bei der Erststart-Einrichtung gibt es noch keine konfigurierte Adresse —
  // ein vorausgefüllter Platzhalter (z. B. der Tauri-Origin) wäre irreführend.
  const [value, setValue] = useState(() =>
    variant === 'setup' ? '' : displayServerUrl(getServerUrl()),
  );
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [testing, setTesting] = useState(false);

  const current = getServerUrl();
  const source = getServerUrlSource();
  const reload = onChanged ?? reloadPage;

  function validate(): string | null {
    const normalized = normalizeServerUrl(value);
    if (normalized === null) {
      setFeedback({
        tone: 'error',
        text: t('server.error.invalid'),
      });
      return null;
    }
    return normalized;
  }

  async function onTest(): Promise<void> {
    const normalized = validate();
    if (normalized === null) return;
    setTesting(true);
    setFeedback({ tone: 'info', text: t('server.checking') });
    try {
      const response = await fetch(healthCheckUrl(normalized), {
        method: 'GET',
        headers: { accept: 'application/json' },
      });
      if (response.ok) {
        setFeedback({
          tone: 'success',
          text: t('server.success', { status: response.status }),
        });
      } else {
        setFeedback({
          tone: 'error',
          text: t('server.httpError', { status: response.status }),
        });
      }
    } catch (cause) {
      const detail = cause instanceof Error && cause.message !== '' ? `: ${cause.message}` : '';
      setFeedback({ tone: 'error', text: t('server.unreachable', { detail }) });
    } finally {
      setTesting(false);
    }
  }

  function onSave(): void {
    const normalized = validate();
    if (normalized === null) return;
    setServerUrl(normalized);
    setFeedback({ tone: 'success', text: t('server.saved') });
    reload();
  }

  function onReset(): void {
    clearServerUrl();
    setValue(displayServerUrl(getServerUrl()));
    setFeedback({ tone: 'info', text: t('server.resetDone') });
    reload();
  }

  if (!open) {
    return (
      <div className="text-center">
        <button
          type="button"
          data-testid="server-url-open"
          className="focus-ring rounded-md px-2 py-1 text-sm text-nx-muted underline decoration-nx-border-strong underline-offset-4 hover:text-nx-text"
          onClick={() => setOpen(true)}
        >
          {t('server.open')}
        </button>
      </div>
    );
  }

  return (
    <Card
      title={t('server.title')}
      description={t('server.description', { brand: t('brand.name') })}
      actions={variant === 'setup' ? undefined : <Badge>{t(SOURCE_LABEL_KEYS[source])}</Badge>}
    >
      <div className="space-y-3">
        {variant === 'setup' ? null : (
          <div>
            <p className="nx-label">{t('server.current')}</p>
            <code className="mt-1 block break-all rounded-md border border-nx-border bg-nx-surface-2 px-2 py-1 font-mono text-xs text-nx-text">
              {displayServerUrl(current)}
            </code>
          </div>
        )}

        <Input
          label={t('server.urlLabel')}
          data-testid="server-url-input"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setFeedback(null);
          }}
          placeholder="https://aetos.example.com"
          hint={t('server.urlHint')}
          autoComplete="url"
          spellCheck={false}
        />

        <div data-testid="server-url-status" role="status" aria-live="polite">
          {feedback ? <Alert tone={feedback.tone}>{feedback.text}</Alert> : null}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            data-testid="server-url-test"
            variant="ghost"
            pending={testing}
            onClick={() => void onTest()}
          >
            {t('server.test')}
          </Button>
          <Button data-testid="server-url-save" onClick={onSave}>
            {variant === 'setup'
              ? t('server.setup.save')
              : variant === 'settings'
                ? t('server.saveSettings')
                : t('server.saveLogin')}
          </Button>
          {variant === 'setup' ? null : (
            <Button data-testid="server-url-reset" variant="ghost" onClick={onReset}>
              {t('server.reset')}
            </Button>
          )}
          {variant === 'login' ? (
            <Button
              variant="subtle"
              onClick={() => {
                setOpen(false);
                setFeedback(null);
              }}
            >
              {t('server.close')}
            </Button>
          ) : null}
        </div>

        {variant === 'settings' ? (
          <Alert tone="info">{t('server.note')}</Alert>
        ) : null}
      </div>
    </Card>
  );
}
