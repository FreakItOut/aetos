import type { ReactNode } from 'react';
import { Button } from './ui';
import { useInstallPrompt } from '../lib/pwa';

/**
 * Dezenter Installationshinweis unter `beforeinstallprompt`.
 * Nicht auf Desktop-App (Tauri), nicht in Dev, nicht nach Dismiss.
 */
export function InstallBanner(): ReactNode {
  const { available, install, dismiss } = useInstallPrompt();
  if (!available) return null;

  return (
    <div
      data-testid="install-banner"
      className="fixed inset-x-3 bottom-3 z-50 mx-auto flex max-w-md flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-zinc-900/95 px-3 py-2.5 text-zinc-100 shadow-2xl shadow-black/50 backdrop-blur"
    >
      <div
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-xl bg-indigo-500/20 text-sm font-bold text-indigo-200 ring-1 ring-indigo-400/20"
      >
        N
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Nexus installieren</p>
        <p className="text-[11px] leading-snug text-zinc-400">
          Als App öffnen — ohne Adressleiste, mit Benachrichtigungen.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button className="px-2.5 py-1.5 text-xs" onClick={() => void install()}>
          Installieren
        </Button>
        <Button
          variant="subtle"
          className="px-2 py-1 text-xs"
          aria-label="Installationshinweis schließen"
          title="Nicht jetzt"
          onClick={dismiss}
        >
          ✕
        </Button>
      </div>
    </div>
  );
}
