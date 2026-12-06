/**
 * E2EE-Auto-Lock: verwirft die In-Memory-Passphrase nach Inaktivität.
 *
 * Regeln:
 *  - Nur im Status `ready` (Unlock-Screen ist bereits aktiv → kein Timer).
 *  - Aktivität (Pointer, Tastatur, Touch, Wheel, Tab wieder sichtbar) setzt
 *    den Inaktivitäts-Timer zurück.
 *  - Während eines Anrufs (`status !== 'idle'`) wird nie gesperrt; der Timer
 *    läuft nach dem Anruf weiter.
 *  - Optional: Tab verborgen → nach kurzer Gnadenfrist sperren, damit ein
 *    schneller Tab-Wechsel nicht sofort sperrt.
 *  - `lock()` verwirft nur Schlüssel im Speicher. IndexedDB, Entwürfe und die
 *    Outbox bleiben unverändert; nach dem Entsperren sendet die Outbox weiter.
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useE2EE } from '../e2ee/E2EEProvider';
import { usePreferences } from './preferences';

/** Gnadenfrist beim Verbergen des Tabs („Beim Verbergen sperren"). */
export const AUTO_LOCK_GRACE_MS = 30_000;

/** Anzeigedauer des Hinweises „Automatisch gesperrt". */
export const AUTO_LOCK_NOTICE_MS = 6_000;

/** Ereignisse, die als Nutzeraktivität gelten. */
export const AUTO_LOCK_ACTIVITY_EVENTS = [
  'pointerdown',
  'keydown',
  'touchstart',
  'wheel',
] as const;

// ── Globaler Anruf-Status ──────────────────────────────────────────────────
// `useCall()` lebt im Chat-Shell; der Auto-Lock liegt global über den Routen.
// Deshalb meldet die Chat-Shell ihren Anrufstatus hierher.

let callActive = false;
const callActivityListeners = new Set<() => void>();

export function isAutoLockCallActive(): boolean {
  return callActive;
}

/** Wird von der Chat-Shell gepflegt (bzw. in Tests direkt gesetzt). */
export function setAutoLockCallActive(active: boolean): void {
  if (callActive === active) return;
  callActive = active;
  for (const listener of callActivityListeners) listener();
}

function subscribeCallActivity(listener: () => void): () => void {
  callActivityListeners.add(listener);
  return () => {
    callActivityListeners.delete(listener);
  };
}

export interface UseAutoLockOptions {
  /**
   * Überschreibt den global gemeldeten Anrufstatus. Nur für Tests/Harnesses;
   * die App nutzt den von `useCall()` veröffentlichten Wert.
   */
  callActive?: boolean | undefined;
}

export interface UseAutoLockResult {
  /** true, solange der Hinweis „Automatisch gesperrt" sichtbar ist. */
  notice: boolean;
  dismissNotice: () => void;
}

/**
 * Inaktivitäts-Timer für den E2EE-Lock. Muss innerhalb des `E2EEProvider`
 * gerendert werden (nutzt `useE2EE()` und die Datenschutz-Preferences).
 */
export function useAutoLock(options: UseAutoLockOptions = {}): UseAutoLockResult {
  const { status, lock } = useE2EE();
  const { privacy } = usePreferences();
  const reportedCallActive = useSyncExternalStore(
    subscribeCallActivity,
    isAutoLockCallActive,
    isAutoLockCallActive,
  );
  const callActive = options.callActive ?? reportedCallActive;
  const timeoutMs = privacy.autoLockMinutes > 0 ? privacy.autoLockMinutes * 60_000 : null;

  const [notice, setNotice] = useState(false);

  // Timer-Callbacks lesen den jeweils aktuellen Zustand, ohne die Effekt-
  // Kette bei jedem Call-/Toggle-Wechsel neu aufzusetzen (das würde den
  // Inaktivitäts-Fortschritt zurücksetzen).
  const callActiveRef = useRef(callActive);
  callActiveRef.current = callActive;
  const lockOnHideRef = useRef(privacy.lockOnHide);
  lockOnHideRef.current = privacy.lockOnHide;

  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) {
        clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (status !== 'ready') return;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    let lastActivity = Date.now();
    /** Idle- und Hide-Timer dürfen im selben Tick nicht doppelt sperren. */
    let didLock = false;

    const clearIdle = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const clearHide = (): void => {
      if (hideTimer !== null) {
        clearTimeout(hideTimer);
        hideTimer = null;
      }
    };

    const autoLock = (): void => {
      if (didLock || callActiveRef.current) return;
      didLock = true;
      lock();
      setNotice(true);
      if (noticeTimerRef.current !== null) clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = setTimeout(() => {
        noticeTimerRef.current = null;
        setNotice(false);
      }, AUTO_LOCK_NOTICE_MS);
    };

    const scheduleIdle = (): void => {
      clearIdle();
      if (timeoutMs === null) return;
      const elapsed = Date.now() - lastActivity;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (callActiveRef.current) {
          // Anruf aktiv: nicht sperren, Timer läuft danach weiter.
          lastActivity = Date.now();
          scheduleIdle();
          return;
        }
        autoLock();
      }, Math.max(0, timeoutMs - elapsed));
    };

    const onActivity = (): void => {
      lastActivity = Date.now();
      scheduleIdle();
    };

    const onVisibility = (): void => {
      if (document.visibilityState !== 'hidden') {
        clearHide();
        lastActivity = Date.now();
        scheduleIdle();
        return;
      }
      clearHide();
      if (!lockOnHideRef.current) return;
      hideTimer = setTimeout(() => {
        hideTimer = null;
        if (document.visibilityState !== 'hidden') return;
        if (!lockOnHideRef.current) return;
        autoLock();
      }, AUTO_LOCK_GRACE_MS);
    };

    scheduleIdle();
    for (const type of AUTO_LOCK_ACTIVITY_EVENTS) {
      window.addEventListener(type, onActivity, { passive: true });
    }
    document.addEventListener('visibilitychange', onVisibility);
    // Bereits verborgen (z. B. nach Unlock im Hintergrund): Gnadenfrist gilt.
    if (lockOnHideRef.current && document.visibilityState === 'hidden') {
      onVisibility();
    }

    return () => {
      clearIdle();
      clearHide();
      for (const type of AUTO_LOCK_ACTIVITY_EVENTS) {
        window.removeEventListener(type, onActivity);
      }
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status, timeoutMs, lock]);

  const dismissNotice = useCallback((): void => {
    if (noticeTimerRef.current !== null) {
      clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
    setNotice(false);
  }, []);

  return { notice, dismissNotice };
}

/** Nur für Tests: Status zwischen Testfällen zurücksetzen. */
export function resetAutoLockForTests(): void {
  setAutoLockCallActive(false);
}
