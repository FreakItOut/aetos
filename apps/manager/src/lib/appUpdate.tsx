import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

/** Anker-ID der Update-Karte in Einstellungen/Über („Details“ scrollt dorthin). */
export const APP_UPDATE_CARD_ID = 'app-update-card';

export const APP_UPDATE_UNAVAILABLE_MESSAGE = 'App-Updates nur in der installierten Version.';

export type AppUpdatePhase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'installing'
  | 'done';

export interface AppUpdateContextValue {
  phase: AppUpdatePhase;
  update: Update | null;
  /** Fehler nur aus manueller Suche/Installation — der Start-Check bleibt still. */
  error: string | null;
  percent: number;
  progressText: string | null;
  /** „Später“ im Banner: blendet den Hinweis für diese Sitzung aus. */
  bannerDismissed: boolean;
  checkForUpdate(options?: { silent?: boolean }): Promise<void>;
  installUpdate(): Promise<void>;
  dismissBanner(): void;
}

/**
 * Läuft der Code in der installierten Tauri-App? Im Browser (und in Tests ohne
 * Tauri-Marker) wird der stille Start-Check übersprungen.
 */
export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return '__TAURI_INTERNALS__' in window || '__TAURI__' in window;
}

type CheckMode = 'silent' | 'manual';
interface InFlightCheck {
  mode: CheckMode;
  promise: Promise<void>;
}

const AppUpdateContext = createContext<AppUpdateContextValue | null>(null);

function useAppUpdateState(autoStart: boolean): AppUpdateContextValue {
  const [phase, setPhase] = useState<AppUpdatePhase>('idle');
  const [update, setUpdate] = useState<Update | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const [progressText, setProgressText] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const startedRef = useRef(false);
  const inFlightRef = useRef<InFlightCheck | null>(null);

  const runCheck = useCallback(async (silent: boolean): Promise<void> => {
    if (!silent) {
      setError(null);
      setUpdate(null);
    }
    setPhase('checking');
    try {
      const result = await check();
      setUpdate(result);
      setPhase(result === null ? 'current' : 'available');
    } catch (cause) {
      setUpdate(null);
      setPhase('idle');
      if (silent) {
        // Stiller Start-Check: Fehler nie als Alert/Toast zeigen.
        return;
      }
      const detail = cause instanceof Error && cause.message !== '' ? ` (${cause.message})` : '';
      setError(`${APP_UPDATE_UNAVAILABLE_MESSAGE}${detail}`);
    }
  }, []);

  const checkForUpdate = useCallback(
    async (options?: { silent?: boolean }): Promise<void> => {
      const silent = options?.silent === true;

      if (silent) {
        if (!isTauriRuntime() || startedRef.current) return;
        startedRef.current = true;
        // Läuft bereits eine Prüfung (z. B. manuell), nicht doppelt starten.
        if (inFlightRef.current !== null) {
          await inFlightRef.current.promise;
          return;
        }
        const promise = runCheck(true);
        const entry: InFlightCheck = { mode: 'silent', promise };
        inFlightRef.current = entry;
        try {
          await promise;
        } finally {
          if (inFlightRef.current === entry) inFlightRef.current = null;
        }
        return;
      }

      // Nur gleiche Modi teilen: Ein manueller Check wartet auf einen laufenden
      // stillen Start-Check und führt danach einen eigenen `check()` aus, damit
      // der Nutzer auf ausdrückliche Anfrage immer eine Rückmeldung bekommt.
      const current = inFlightRef.current;
      if (current !== null) {
        if (current.mode === 'manual') {
          await current.promise;
          return;
        }
        await current.promise;
      }
      const afterWait = inFlightRef.current;
      if (afterWait !== null && afterWait.mode === 'manual') {
        await afterWait.promise;
        return;
      }
      const promise = runCheck(false);
      const entry: InFlightCheck = { mode: 'manual', promise };
      inFlightRef.current = entry;
      try {
        await promise;
      } finally {
        if (inFlightRef.current === entry) inFlightRef.current = null;
      }
    },
    [runCheck],
  );

  useEffect(() => {
    if (!autoStart) return;
    void checkForUpdate({ silent: true });
  }, [autoStart, checkForUpdate]);

  const installUpdate = useCallback(async (): Promise<void> => {
    if (update === null) return;
    setError(null);
    setPercent(0);
    setProgressText('Update wird heruntergeladen …');
    setPhase('installing');
    try {
      let total = 0;
      let received = 0;
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0;
          received = 0;
          setProgressText('Update wird heruntergeladen …');
        } else if (event.event === 'Progress') {
          received += event.data.chunkLength;
          if (total > 0) {
            setPercent(Math.min(99, Math.round((received / total) * 100)));
          }
        } else {
          setPercent(100);
          setProgressText('Update installiert — App startet neu …');
        }
      });
      await relaunch();
      setPhase('done');
    } catch (cause) {
      setPhase('available');
      setError(
        `${cause instanceof Error && cause.message !== '' ? cause.message : 'App-Update fehlgeschlagen.'} Was tun? App neu starten und erneut versuchen.`,
      );
    }
  }, [update]);

  const dismissBanner = useCallback((): void => {
    setBannerDismissed(true);
  }, []);

  return useMemo<AppUpdateContextValue>(
    () => ({
      phase,
      update,
      error,
      percent,
      progressText,
      bannerDismissed,
      checkForUpdate,
      installUpdate,
      dismissBanner,
    }),
    [
      phase,
      update,
      error,
      percent,
      progressText,
      bannerDismissed,
      checkForUpdate,
      installUpdate,
      dismissBanner,
    ],
  );
}

/**
 * Gemeinsamer Update-Zustand für Karte und Banner. Der stille Start-Check läuft
 * genau einmal beim Einbinden in der Tauri-App; `AppUpdateCard` und
 * `AppUpdateBanner` teilen sich das Ergebnis.
 */
export function AppUpdateProvider({ children }: { children: ReactNode }): ReactNode {
  const value = useAppUpdateState(true);
  return <AppUpdateContext.Provider value={value}>{children}</AppUpdateContext.Provider>;
}

/**
 * Zugriff auf den Update-Zustand. Ohne Provider (z. B. isoliert gerenderte
 * Karte in Tests oder auf einer Unterseite) fällt der Hook auf einen lokalen
 * Zustand ohne Start-Check zurück.
 */
export function useAppUpdate(): AppUpdateContextValue {
  const context = useContext(AppUpdateContext);
  const fallback = useAppUpdateState(false);
  return context ?? fallback;
}
