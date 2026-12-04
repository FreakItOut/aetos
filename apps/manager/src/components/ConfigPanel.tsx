import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { effectiveConfig, type EffectiveConfig } from '../lib/ipc';
import { configExportName, configJson, configRows } from '../lib/config';
import { Alert, Button, Card } from './ui';

const ERROR_MESSAGE =
  'Konfiguration konnte nicht geladen werden. Was tun? Prüfe den Datenordner und versuche es erneut.';

async function copyText(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  if (clipboard !== undefined && typeof clipboard.writeText === 'function') {
    await clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
  area.remove();
  if (!copied) throw new Error('Zwischenablage ist nicht verfügbar.');
}

/**
 * Read-only-Karte „Konfiguration“: effektive Server-Konfiguration,
 * redigiert vom Backend. Es gibt bewusst weder Schreiben noch Neustart.
 */
export function ConfigPanel(): ReactNode {
  const [config, setConfig] = useState<EffectiveConfig | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; message: string } | null>(
    null,
  );
  const mounted = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    if (!mounted.current) return;
    setBusy(true);
    setError(null);
    try {
      if (typeof effectiveConfig !== 'function') {
        throw new Error('IPC nicht verfügbar.');
      }
      const next = await effectiveConfig();
      if (!mounted.current) return;
      setConfig(next);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : ERROR_MESSAGE);
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  async function copy(): Promise<void> {
    if (config === null) return;
    setNotice(null);
    try {
      await copyText(configJson(config));
      setNotice({ tone: 'success', message: 'Konfiguration als JSON kopiert.' });
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: `${cause instanceof Error ? cause.message : 'Kopieren fehlgeschlagen.'} Was tun? JSON exportieren.`,
      });
    }
  }

  function exportJson(): void {
    if (config === null) return;
    setNotice(null);
    try {
      const blob = new Blob([configJson(config)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = configExportName();
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ tone: 'success', message: 'Konfiguration exportiert.' });
    } catch (cause) {
      setNotice({
        tone: 'error',
        message: `${cause instanceof Error ? cause.message : 'Export fehlgeschlagen.'} Was tun? Werte manuell kopieren.`,
      });
    }
  }

  const rows = config === null ? [] : configRows(config);

  return (
    <Card
      title="Konfiguration"
      description="Effektive Server-Konfiguration – nur lesen, ohne Tokens, Schlüssel oder Passwörter."
      actions={
        <>
          <Button
            data-testid="config-refresh"
            variant="ghost"
            pending={busy}
            onClick={() => void refresh()}
          >
            Neu laden
          </Button>
          <Button
            data-testid="config-copy"
            variant="secondary"
            disabled={config === null}
            onClick={() => void copy()}
          >
            Kopieren
          </Button>
          <Button
            data-testid="config-export"
            variant="secondary"
            disabled={config === null}
            onClick={exportJson}
          >
            Als JSON exportieren
          </Button>
        </>
      }
    >
      {error !== null ? (
        <Alert>
          <span data-testid="config-error">{error}</span>
        </Alert>
      ) : null}

      {config === null ? (
        <p className="muted" data-testid="config-loading" aria-busy={busy}>
          {busy ? 'Konfiguration wird geladen …' : 'Noch keine Konfiguration.'}
        </p>
      ) : (
        <>
          <dl className="config-grid" data-testid="config-panel">
            {rows.map((row) => (
              <div className="config-row" key={row.id} data-testid={`config-${row.id}`}>
                <dt className="config-label">{row.label}</dt>
                <dd className="config-value mono" title={row.value}>
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>

          {config.warnings.length > 0 ? (
            <div className="config-warnings" data-testid="config-warnings">
              <span className="config-warnings-title">Hinweise</span>
              <ul>
                {config.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <p className="config-hint">
            Änderungen sind hier bewusst nicht möglich; dafür den Einrichtungs-Assistenten
            verwenden. Die Ansicht enthält nur redigierte Werte.
          </p>
        </>
      )}

      {notice !== null ? (
        <p
          className={`log-notice ${notice.tone === 'error' ? 'log-notice-error' : 'log-notice-success'}`}
          data-testid="config-notice"
          role={notice.tone === 'error' ? 'alert' : 'status'}
        >
          {notice.message}
        </p>
      ) : null}
    </Card>
  );
}
