import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Refresh-Cookie muss für die Desktop-WebView (cross-site) SameSite=None+Secure
 * nutzen, sonst wird es bei POST /auth/refresh nicht gesendet.
 */
describe.runIf(integrationEnabled)('Refresh-Cookie: SameSite nach Origin', () => {
  let h: IntegrationHarness;
  const PASSWORD = 'ein-sehr-langes-passwort';

  beforeAll(async () => {
    h = await createHarness();
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterAll(async () => {
    await h?.close();
  });

  function refreshCookieHeader(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw.map(String) : [String(raw ?? '')];
    const entry = list.find((value) => value.startsWith('nexus_refresh='));
    if (!entry) throw new Error(`kein Refresh-Cookie in set-cookie: ${list.join(' | ')}`);
    return entry;
  }

  function cookiePair(setCookie: string): string {
    return setCookie.split(';')[0] ?? '';
  }

  async function loginWithOrigin(
    handle: string,
    origin: string,
  ): Promise<{ status: number; setCookie: string; accessToken: string }> {
    const response = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin },
      payload: { handle, password: PASSWORD },
    });
    const body = response.json() as { accessToken?: { token?: string } };
    return {
      status: response.statusCode,
      setCookie: refreshCookieHeader(response),
      accessToken: body.accessToken?.token ?? '',
    };
  }

  it('Tauri-Origin → SameSite=None; Secure', async () => {
    await h.register('alice', { password: PASSWORD });
    const login = await loginWithOrigin('alice', 'tauri://localhost');

    expect(login.status).toBe(200);
    expect(login.setCookie).toMatch(/SameSite=None/i);
    expect(login.setCookie).toMatch(/;\s*Secure/i);
    expect(login.setCookie).toMatch(/HttpOnly/i);
  });

  it('Web-Origin → SameSite=Lax (kein None)', async () => {
    await h.register('alice', { password: PASSWORD });
    const login = await loginWithOrigin('alice', 'http://localhost:5173');

    expect(login.status).toBe(200);
    expect(login.setCookie).toMatch(/SameSite=Lax/i);
    expect(login.setCookie).not.toMatch(/SameSite=None/i);
  });

  it('Refresh funktioniert mit dem Tauri-Cookie und bleibt SameSite=None', async () => {
    await h.register('alice', { password: PASSWORD });
    const login = await loginWithOrigin('alice', 'tauri://localhost');

    const refresh = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: {
        origin: 'tauri://localhost',
        cookie: cookiePair(login.setCookie),
      },
    });

    expect(refresh.statusCode, refresh.body).toBe(200);
    const rotated = refreshCookieHeader(refresh);
    expect(rotated).toMatch(/SameSite=None/i);
    expect(rotated).toMatch(/;\s*Secure/i);
  });

  it('Clear-Cookie (Logout) nutzt dieselben Tauri-Attribute', async () => {
    await h.register('alice', { password: PASSWORD });
    const login = await loginWithOrigin('alice', 'tauri://localhost');

    const logout = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/logout',
      headers: {
        origin: 'tauri://localhost',
        cookie: cookiePair(login.setCookie),
        authorization: `Bearer ${login.accessToken}`,
      },
      payload: { allDevices: false },
    });

    expect(logout.statusCode, logout.body).toBe(200);
    const cleared = refreshCookieHeader(logout);
    expect(cleared).toMatch(/SameSite=None/i);
    expect(cleared).toMatch(/;\s*Secure/i);
  });
});
