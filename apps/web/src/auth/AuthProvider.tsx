import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { LoginRequest, MyProfile, RegisterRequest } from '@nexus/protocol';
import { apiClient, SESSION_EXPIRED_EVENT } from '../lib/client';
import { getServerUrl } from '../lib/server-url';
import { clearAccountScope, setAccountScope } from '../lib/accountScope';
import { beginOnboardingAfterLogin, startOnboarding } from '../lib/onboarding';

type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

interface AuthContextValue {
  status: AuthStatus;
  profile: MyProfile | null;
  signIn(input: LoginRequest): Promise<'ok' | 'mfa_required'>;
  completeMfa(mfaToken: string, code: string): Promise<void>;
  signInWithPasskey(handle?: string): Promise<void>;
  signUp(input: RegisterRequest): Promise<void>;
  signOut(): Promise<void>;
  reloadProfile(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }): ReactNode {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [profile, setProfile] = useState<MyProfile | null>(null);

  const applyAuthenticated = useCallback(async (): Promise<void> => {
    const next = await apiClient.me();
    // Konto-/Server-Scope für lokale Onboarding- und Backup-Metadaten setzen,
    // bevor die Auth-Methode zurückkehrt (Login/MFA/Passkey/Registrierung).
    setAccountScope({
      server: getServerUrl(),
      userId: next.user.id,
      handle: next.user.handle,
    });
    setProfile(next);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // HttpOnly-Refresh-Cookie auswerten (überlebt Tab-Neustarts).
        await apiClient.refresh();
        const next = await apiClient.me();
        if (cancelled) return;
        setAccountScope({
          server: getServerUrl(),
          userId: next.user.id,
          handle: next.user.handle,
        });
        setProfile(next);
        setStatus('authenticated');
      } catch {
        if (cancelled) return;
        clearAccountScope();
        setProfile(null);
        setStatus('unauthenticated');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onExpired = (): void => {
      clearAccountScope();
      setProfile(null);
      setStatus('unauthenticated');
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      profile,
      async signIn(input) {
        const result = await apiClient.login(input);
        if (result.status === 'ok') {
          await applyAuthenticated();
          beginOnboardingAfterLogin();
          return 'ok';
        }
        return 'mfa_required';
      },
      async completeMfa(mfaToken, code) {
        await apiClient.completeMfa({ mfaToken, code });
        await applyAuthenticated();
        beginOnboardingAfterLogin();
      },
      async signInWithPasskey(handle) {
        const { challengeId, options } = await apiClient.passkeyLoginOptions(handle);
        const { startAuthentication } = await import('@simplewebauthn/browser');
        const response = await startAuthentication({ optionsJSON: options as never });
        await apiClient.passkeyLoginVerify(challengeId, response);
        await applyAuthenticated();
        beginOnboardingAfterLogin();
      },
      async signUp(input) {
        await apiClient.register(input);
        await applyAuthenticated();
        // Frisches Konto → Erststart-Onboarding (Backup-Hinweis + „Alles bereit“).
        startOnboarding();
      },
      async signOut() {
        try {
          await apiClient.logout();
        } finally {
          clearAccountScope();
          setProfile(null);
          setStatus('unauthenticated');
        }
      },
      async reloadProfile() {
        await applyAuthenticated();
      },
    }),
    [status, profile, applyAuthenticated],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth muss innerhalb von <AuthProvider> genutzt werden.');
  return context;
}
