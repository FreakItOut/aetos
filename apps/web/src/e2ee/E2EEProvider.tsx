import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { NexusE2EE } from '@nexus/sdk';
import { useAuth } from '../auth/AuthProvider';
import { useT } from '../i18n/I18nProvider';
import {
  classifyE2EEError,
  getE2EE,
  getE2EEFingerprint,
  hasStoredSalt,
  lockE2EE,
  resetLocalE2EE,
  setupE2EE,
  unlockE2EE,
  type E2EEOpenMode,
} from '../lib/e2ee';

export type E2EEStatus = 'locked' | 'unlocking' | 'ready';

export interface E2EEContextValue {
  status: E2EEStatus;
  /** Salt bereits vorhanden? (Setup vs. Unlock in der UI) */
  hasSalt: boolean;
  /** Nur gesetzt, wenn `status === 'ready'`. */
  e2ee: NexusE2EE | null;
  /** Fingerprint der eigenen Identity (aus `bootstrap()`), null wenn gesperrt. */
  fingerprint: string | null;
  /** Letzter Fehler (bereits verständlich, kein Stacktrace). */
  error: string | null;
  /** Unvollständiger Einrichtungsversuch (Store ohne Salt) erkannt. */
  orphanedStore: boolean;
  unlock(passphrase: string): Promise<void>;
  setup(passphrase: string): Promise<void>;
  lock(): void;
  /** Löscht lokale E2EE-Daten (Key-Store + Salt) und setzt den State zurück. */
  resetLocalData(): Promise<void>;
}

const E2EEContext = createContext<E2EEContextValue | null>(null);

export function E2EEProvider({ children }: { children: ReactNode }): ReactNode {
  const t = useT();
  const { status: authStatus } = useAuth();
  const [status, setStatus] = useState<E2EEStatus>('locked');
  const [fingerprint, setFingerprint] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hasSalt, setHasSalt] = useState<boolean>(() => hasStoredSalt());
  const [orphanedStore, setOrphanedStore] = useState(false);

  const lock = useCallback((): void => {
    lockE2EE();
    setFingerprint(null);
    setError(null);
    setStatus('locked');
  }, []);

  const resetLocalData = useCallback(async (): Promise<void> => {
    await resetLocalE2EE();
    setOrphanedStore(false);
    setError(null);
    setFingerprint(null);
    setHasSalt(false);
    setStatus('locked');
  }, []);

  const run = useCallback(async (action: () => Promise<NexusE2EE>, mode: E2EEOpenMode): Promise<void> => {
    setStatus('unlocking');
    setError(null);
    setOrphanedStore(false);
    try {
      await action();
      setFingerprint(getE2EEFingerprint());
      setStatus('ready');
      setHasSalt(true);
    } catch (cause) {
      lockE2EE();
      setFingerprint(null);
      setStatus('locked');
      // Salt kann nach `NexusE2EE.create` bereits persistiert sein (Upload-Fehler).
      setHasSalt(hasStoredSalt());

      const failure = classifyE2EEError(cause, mode);
      const message =
        failure === 'orphaned-store'
          ? t('e2ee.error.orphanedStore')
          : failure === 'wrong-passphrase'
            ? t('e2ee.error.wrongPassphrase')
            : cause instanceof Error && cause.message
              ? cause.message
              : t('e2ee.error.unlock');
      setOrphanedStore(failure === 'orphaned-store');
      setError(message);
      throw new Error(message);
    }
  }, [t]);

  const unlock = useCallback((passphrase: string): Promise<void> => run(() => unlockE2EE(passphrase), 'unlock'), [run]);
  const setup = useCallback((passphrase: string): Promise<void> => run(() => setupE2EE(passphrase), 'setup'), [run]);

  // „lock() beim Logout": Session verloren/beendet → Instanz verwerfen.
  useEffect(() => {
    if (authStatus === 'unauthenticated') lock();
  }, [authStatus, lock]);

  const value = useMemo<E2EEContextValue>(
    () => ({
      status,
      hasSalt,
      e2ee: status === 'ready' ? getE2EE() : null,
      fingerprint,
      error,
      orphanedStore,
      unlock,
      setup,
      lock,
      resetLocalData,
    }),
    [status, hasSalt, fingerprint, error, orphanedStore, unlock, setup, lock, resetLocalData],
  );

  return <E2EEContext.Provider value={value}>{children}</E2EEContext.Provider>;
}

export function useE2EE(): E2EEContextValue {
  const context = useContext(E2EEContext);
  if (!context) throw new Error('useE2EE muss innerhalb von <E2EEProvider> genutzt werden.');
  return context;
}
