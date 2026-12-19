// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

const api = vi.hoisted(() => ({
  refresh: vi.fn(),
  me: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  register: vi.fn(),
  completeMfa: vi.fn(),
}));

vi.mock('../src/lib/client', () => ({
  SESSION_EXPIRED_EVENT: 'nexus:session-expired',
  apiClient: {
    refresh: api.refresh,
    me: api.me,
    login: api.login,
    logout: api.logout,
    register: api.register,
    completeMfa: api.completeMfa,
  },
}));

import { AuthProvider, useAuth } from '../src/auth/AuthProvider';
import { clearAccountScope, getAccountScope, setAccountScope } from '../src/lib/accountScope';
import {
  completeOnboarding,
  readOnboardingState,
  resetOnboardingForTests,
  startOnboarding,
} from '../src/lib/onboarding';
import { markKeyBackupCreated, resetSecurityMetaForTests } from '../src/lib/securityDashboard';

function profile(id: string, handle: string) {
  return {
    user: {
      id,
      handle,
      displayName: handle,
      avatarUrl: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
    email: null,
    totpEnabled: false,
    passkeyCount: 0,
  };
}

function wrapper({ children }: { children: ReactNode }): ReactNode {
  return <AuthProvider>{children}</AuthProvider>;
}

beforeEach(() => {
  localStorage.clear();
  resetOnboardingForTests();
  resetSecurityMetaForTests();
  clearAccountScope();
  for (const mock of Object.values(api)) mock.mockReset();
  api.refresh.mockRejectedValue(new Error('keine Session'));
  api.logout.mockResolvedValue(undefined);
  api.register.mockResolvedValue(undefined);
  api.completeMfa.mockResolvedValue(undefined);
});

afterEach(() => {
  clearAccountScope();
  resetOnboardingForTests();
  resetSecurityMetaForTests();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('AuthProvider – Onboarding-Scope pro Konto/Server', () => {
  it('setzt beim Login den Konto-Scope und trennt zwei Nutzer auf demselben Browser', async () => {
    api.login.mockResolvedValue({ status: 'ok' });
    api.me
      .mockResolvedValueOnce(profile('user-a', 'alice'))
      .mockResolvedValueOnce(profile('user-b', 'bob'));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('unauthenticated'));

    await act(async () => {
      await expect(result.current.signIn({ handle: 'alice', password: 'x' })).resolves.toBe('ok');
    });
    expect(getAccountScope()).toMatchObject({ server: '/api/v1', userId: 'user-a', handle: 'alice' });
    expect(readOnboardingState()?.backup).toBe('pending');

    // Nutzer A schließt das Onboarding ab und erstellt ein Backup.
    markKeyBackupCreated();
    completeOnboarding();

    await act(async () => {
      await result.current.signOut();
    });
    expect(getAccountScope()).toBeNull();
    expect(readOnboardingState()).toBeNull();

    // Nutzer B erbt weder A's Abschluss noch A's Backup.
    await act(async () => {
      await expect(result.current.signIn({ handle: 'bob', password: 'x' })).resolves.toBe('ok');
    });
    expect(getAccountScope()).toMatchObject({ userId: 'user-b', handle: 'bob' });
    expect(readOnboardingState()?.backup).toBe('pending');
    expect(readOnboardingState()?.completedAt).toBeNull();
  });

  it('startet nach Registrierung ein frisches Onboarding für das neue Konto', async () => {
    api.register.mockResolvedValueOnce(undefined);
    api.me.mockResolvedValueOnce(profile('user-c', 'carol'));

    // Früheres Konto auf demselben Gerät hat bereits abgeschlossen.
    setAccountScope({ server: '/api/v1', userId: 'user-old', handle: 'old' });
    startOnboarding();
    completeOnboarding();
    clearAccountScope();

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('unauthenticated'));

    await act(async () => {
      await result.current.signUp({
        handle: 'carol',
        displayName: 'Carol',
        password: 'correct horse battery',
      });
    });

    expect(getAccountScope()).toMatchObject({ userId: 'user-c', handle: 'carol' });
    expect(readOnboardingState()?.backup).toBe('pending');
    expect(readOnboardingState()?.completedAt).toBeNull();
  });

  it('setzt den Scope erst nach abgeschlossenem MFA-Schritt', async () => {
    api.login.mockResolvedValueOnce({ status: 'mfa_required' });
    api.me.mockResolvedValueOnce(profile('user-d', 'dave'));

    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.status).toBe('unauthenticated'));

    await act(async () => {
      await expect(result.current.signIn({ handle: 'dave', password: 'x' })).resolves.toBe(
        'mfa_required',
      );
    });
    expect(getAccountScope()).toBeNull();
    expect(readOnboardingState()).toBeNull();

    await act(async () => {
      await result.current.completeMfa('mfa-token', '123456');
    });
    expect(getAccountScope()).toMatchObject({ userId: 'user-d', handle: 'dave' });
    expect(readOnboardingState()?.backup).toBe('pending');
  });
});
