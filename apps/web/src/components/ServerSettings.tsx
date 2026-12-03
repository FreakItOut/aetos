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

export type ServerSettingsVariant = 'login' | 'settings';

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

const SOURCE_LABEL: Record<ServerUrlSource, string> = {
  stored: 'Eigener Server',
  build: 'Build-Default',
  'same-origin': 'Gleiche Origin',
};

function reloadPage(): void {
  if (typeof window !== 'undefined') window.location.reload();
}

/**
 * Panel für die Laufzeit-Server-URL.
 *
 * Auf der Login-Seite als dezenter „Server"-Link, in den Einstellungen direkt
 * sichtbar. Gemeinsame Logik: validieren, Health-Check, speichern, zurücksetzen.
 */
export function ServerSettings({ variant = 'login', onChanged }: ServerSettingsProps): ReactNode {
  const [open, setOpen] = useState(variant === 'settings');
  const [value, setValue] = useState(() => displayServerUrl(getServerUrl()));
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
        text: 'Bitte eine gültige http(s)-URL angeben — z. B. https://nexus.example.com. http ist nur für localhost erlaubt.',
      });
      return null;
    }
    return normalized;
  }

  async function onTest(): Promise<void> {
    const normalized = validate();
    if (normalized === null) return;
    setTesting(true);
    setFeedback({ tone: 'info', text: 'Verbindung wird geprüft …' });
    try {
      const response = await fetch(healthCheckUrl(normalized), {
        method: 'GET',
        headers: { accept: 'application/json' },
      });
      if (response.ok) {
        setFeedback({ tone: 'success', text: `Verbindung erfolgreich (HTTP ${response.status}).` });
      } else {
        setFeedback({ tone: 'error', text: `Server antwortet mit HTTP ${response.status}.` });
      }
    } catch (cause) {
      const detail = cause instanceof Error && cause.message !== '' ? `: ${cause.message}` : '';
      setFeedback({ tone: 'error', text: `Server nicht erreichbar${detail}` });
    } finally {
      setTesting(false);
    }
  }

  function onSave(): void {
    const normalized = validate();
    if (normalized === null) return;
    setServerUrl(normalized);
    setFeedback({ tone: 'success', text: 'Gespeichert. Client wird neu geladen …' });
    reload();
  }

  function onReset(): void {
    clearServerUrl();
    setValue(displayServerUrl(getServerUrl()));
    setFeedback({ tone: 'info', text: 'Zurückgesetzt. Client wird neu geladen …' });
    reload();
  }

  if (!open) {
    return (
      <div className="text-center">
        <button
          type="button"
          data-testid="server-url-open"
          className="focus-ring rounded-md px-2 py-1 text-sm text-zinc-400 underline decoration-zinc-600 underline-offset-4 hover:text-zinc-200"
          onClick={() => setOpen(true)}
        >
          Server
        </button>
      </div>
    );
  }

  return (
    <Card
      title="Server"
      description="Verbinde diesen Client mit einem selbst gehosteten Nexus-Server."
      actions={<Badge>{SOURCE_LABEL[source]}</Badge>}
    >
      <div className="space-y-3">
        <div>
          <p className="text-xs tracking-wide text-zinc-500 uppercase">Aktuell</p>
          <code className="mt-1 block break-all rounded-md bg-white/5 px-2 py-1 font-mono text-xs text-zinc-200">
            {displayServerUrl(current)}
          </code>
        </div>

        <Input
          label="Server-URL"
          data-testid="server-url-input"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setFeedback(null);
          }}
          placeholder="https://nexus.example.com"
          hint="https://host oder https://host/api/v1 — http nur für localhost."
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
            Verbindung testen
          </Button>
          <Button data-testid="server-url-save" onClick={onSave}>
            {variant === 'settings' ? 'Server wechseln' : 'Speichern & neu laden'}
          </Button>
          <Button data-testid="server-url-reset" variant="ghost" onClick={onReset}>
            Zurücksetzen
          </Button>
          {variant === 'login' ? (
            <Button
              variant="subtle"
              onClick={() => {
                setOpen(false);
                setFeedback(null);
              }}
            >
              Schließen
            </Button>
          ) : null}
        </div>

        {variant === 'settings' ? (
          <Alert tone="info">
            Beim Wechsel wird die lokale Sitzung beendet. E2EE-Schlüssel und der lokale
            Schlüsselspeicher bleiben auf diesem Gerät erhalten.
          </Alert>
        ) : null}
      </div>
    </Card>
  );
}
