import { describe, expect, it } from 'vitest';
import type { FastifyReply } from 'fastify';
import type { AppConfig } from '../../src/config';
import {
  REFRESH_COOKIE_PATH,
  clearRefreshCookie,
  isTauriOrigin,
  refreshCookiePath,
  refreshCookieSecurity,
  setRefreshCookie,
} from '../../src/lib/cookies';

function configWith(secure: boolean): AppConfig {
  return { sessionCookie: { name: 'nexus_refresh', secure, domain: undefined } } as AppConfig;
}

function cookieConfig(options: { name: string; secure?: boolean; domain?: string }): AppConfig {
  return {
    sessionCookie: {
      name: options.name,
      secure: options.secure ?? true,
      domain: options.domain,
    },
    refreshTokenTtlDays: 30,
  } as AppConfig;
}

function fakeReply(origin?: string) {
  const setCookies: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];
  const cleared: Array<{ name: string; options: Record<string, unknown> }> = [];
  const reply = {
    request: { headers: origin ? { origin } : {} },
    setCookie: (name: string, value: string, options: Record<string, unknown>) => {
      setCookies.push({ name, value, options });
    },
    clearCookie: (name: string, options: Record<string, unknown>) => {
      cleared.push({ name, options });
    },
  } as unknown as FastifyReply;
  return { reply, setCookies, cleared };
}

describe('isTauriOrigin', () => {
  it('erkennt Tauri-Origins per URL-Parsing', () => {
    expect(isTauriOrigin('tauri://localhost')).toBe(true);
    expect(isTauriOrigin('http://tauri.localhost')).toBe(true);
    expect(isTauriOrigin('https://tauri.localhost')).toBe(true);
    expect(isTauriOrigin('http://tauri.localhost:5173')).toBe(true);
  });

  it('lehnt Web-/fremde Origins ab', () => {
    expect(isTauriOrigin(undefined)).toBe(false);
    expect(isTauriOrigin(null)).toBe(false);
    expect(isTauriOrigin('')).toBe(false);
    expect(isTauriOrigin('http://localhost:5173')).toBe(false);
    expect(isTauriOrigin('https://nexus.example.com')).toBe(false);
    expect(isTauriOrigin('tauri://evil.example.com')).toBe(false);
    expect(isTauriOrigin('kein-origin')).toBe(false);
  });
});

describe('refreshCookieSecurity', () => {
  it('nutzt SameSite=None + Secure für Tauri (cross-site)', () => {
    expect(refreshCookieSecurity(configWith(false), 'tauri://localhost')).toEqual({
      sameSite: 'none',
      secure: true,
    });
    expect(refreshCookieSecurity(configWith(false), 'http://tauri.localhost')).toEqual({
      sameSite: 'none',
      secure: true,
    });
  });

  it('nutzt SameSite=Lax + Config-Secure für Web', () => {
    expect(refreshCookieSecurity(configWith(false), 'http://localhost:5173')).toEqual({
      sameSite: 'lax',
      secure: false,
    });
    expect(refreshCookieSecurity(configWith(true), 'https://nexus.example.com')).toEqual({
      sameSite: 'lax',
      secure: true,
    });
    expect(refreshCookieSecurity(configWith(false), undefined)).toEqual({
      sameSite: 'lax',
      secure: false,
    });
  });
});

describe('__Host-Refresh-Cookie', () => {
  it('setzt für __Host- Path=/ , Secure und kein Domain (auch bei konfigurierter Domain)', () => {
    const config = cookieConfig({ name: '__Host-nexus_refresh', domain: 'nexus.example.com' });
    expect(isTauriOrigin('https://nexus.example.com')).toBe(false);
    expect(refreshCookiePath(config)).toBe('/');

    const { reply, setCookies } = fakeReply('https://app.nexus.example.com');
    setRefreshCookie(reply, config, 'refresh-token');
    expect(setCookies).toHaveLength(1);
    const { options } = setCookies[0]!;
    expect(options['path']).toBe('/');
    expect(options['secure']).toBe(true);
    expect(options['httpOnly']).toBe(true);
    expect(options['sameSite']).toBe('lax');
    expect(options['domain']).toBeUndefined();

    // Clear nutzt dieselben Attribute (sonst bleibt das Cookie liegen).
    const { reply: clearReply, cleared } = fakeReply('https://app.nexus.example.com');
    clearRefreshCookie(clearReply, config);
    expect(cleared[0]?.options).toMatchObject({ path: '/', secure: true });
    expect(cleared[0]?.options['domain']).toBeUndefined();
  });

  it('behält für normale Cookie-Namen den begrenzten Auth-Pfad (und Domain)', () => {
    const config = cookieConfig({ name: 'nexus_refresh', domain: 'nexus.example.com' });
    expect(refreshCookiePath(config)).toBe(REFRESH_COOKIE_PATH);

    const { reply, setCookies } = fakeReply('https://app.nexus.example.com');
    setRefreshCookie(reply, config, 'refresh-token');
    const { options } = setCookies[0]!;
    expect(options['path']).toBe('/api/v1/auth');
    expect(options['domain']).toBe('nexus.example.com');
  });
});
