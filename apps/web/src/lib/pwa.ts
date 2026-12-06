import { useEffect, useState } from 'react';
import { isTauriRuntime } from './client';

/** Dismiss-Flag des Installationsbanners (nur wenn `beforeinstallprompt` kam). */
export const INSTALL_BANNER_DISMISSED_KEY = 'nexus.pwa.installDismissed';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function installDismissed(): boolean {
  try {
    return localStorage.getItem(INSTALL_BANNER_DISMISSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function dismissInstallBanner(): void {
  try {
    localStorage.setItem(INSTALL_BANNER_DISMISSED_KEY, 'true');
  } catch {
    // Ignorieren — Banner bleibt für die Sitzung verborgen.
  }
}

/** Service Worker nur im Production-Build und nie in der Desktop-App (Tauri). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (isTauriRuntime()) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .register('/sw.js')
    .then((registration) => {
      // Aktionen (open/mute/accept/decline) brauchen `registration.showNotification`;
      // die Registrierung wird im Notification-Modul zwischengespeichert.
      void import('../notifications/notifications')
        .then((module) => module.__setServiceWorkerRegistration(registration))
        .catch(() => undefined);
    })
    .catch(() => undefined);
}

/**
 * Installationshinweis: erscheint ausschließlich, wenn der Browser
 * `beforeinstallprompt` anbietet — nicht auf Desktop-App/Tauri.
 */
export function useInstallPrompt(): {
  available: boolean;
  install: () => Promise<void>;
  dismiss: () => void;
} {
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(() => installDismissed());

  useEffect(() => {
    if (isTauriRuntime()) return;
    if (typeof window === 'undefined') return;
    if (
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(display-mode: standalone)').matches
    ) {
      return;
    }
    const onBeforeInstall = (event: Event): void => {
      event.preventDefault();
      setPromptEvent(event as BeforeInstallPromptEvent);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  return {
    available: promptEvent !== null && !dismissed,
    install: async () => {
      if (promptEvent === null) return;
      try {
        await promptEvent.prompt();
        const choice = await promptEvent.userChoice;
        if (choice.outcome === 'accepted') setPromptEvent(null);
      } catch {
        // Vom Browser abgelehnt/nicht mehr verfügbar.
      }
    },
    dismiss: () => {
      dismissInstallBanner();
      setDismissed(true);
    },
  };
}
