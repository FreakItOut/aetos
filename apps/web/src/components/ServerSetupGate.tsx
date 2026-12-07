import { useEffect, useState, type ReactNode } from 'react';
import { ServerSettings } from './ServerSettings';
import { useT } from '../i18n/I18nProvider';
import { SERVER_CHANGED_EVENT, isServerSetupRequired } from '../lib/server-url';

/**
 * Sperrseite für den Erststart eines Desktop-Builds ohne eingebackene
 * Server-URL.
 *
 * Solange keine Server-Adresse konfiguriert ist, wird die App nicht gerendert —
 * so schickt auch der `AuthProvider` keine Requests an ein unbekanntes Ziel.
 * Sobald eine URL gespeichert ist (`SERVER_CHANGED_EVENT`), verschwindet die
 * Sperrseite; ein zweites Fenster wird über das `storage`-Event nachgezogen.
 */
export function ServerSetupGate({ children }: { children: ReactNode }): ReactNode {
  const t = useT();
  const [required, setRequired] = useState(() => isServerSetupRequired());

  useEffect(() => {
    function recompute(): void {
      setRequired(isServerSetupRequired());
    }
    window.addEventListener(SERVER_CHANGED_EVENT, recompute);
    window.addEventListener('storage', recompute);
    return () => {
      window.removeEventListener(SERVER_CHANGED_EVENT, recompute);
      window.removeEventListener('storage', recompute);
    };
  }, []);

  if (!required) return children;

  return (
    <div
      data-testid="server-setup-gate"
      className="nx-hex-pattern relative flex min-h-full items-center justify-center overflow-hidden bg-nx-bg px-4 py-10 text-nx-text sm:py-14"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 size-96 -translate-x-1/2 rounded-full bg-[var(--nx-accent-soft)] blur-3xl"
      />
      <div className="relative w-full max-w-sm space-y-5">
        <div className="text-center">
          <h1 className="text-[24px] font-semibold tracking-tight text-nx-text">
            {t('server.setup.title')}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-nx-muted">
            {t('server.setup.description', { brand: t('brand.name') })}
          </p>
        </div>

        <ServerSettings variant="setup" onChanged={() => {}} />

        <p className="text-center text-xs leading-relaxed text-nx-muted">
          {t('server.setup.hint', { brand: t('brand.name') })}
        </p>
      </div>
    </div>
  );
}
