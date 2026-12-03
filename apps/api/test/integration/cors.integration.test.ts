import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * CORS-Preflight für die Desktop-App: Die Tauri-Origins müssen die drei
 * Device-Header (Name/Plattform/Install-ID) anfragen dürfen — sonst scheitert
 * der Login im Desktop mit „Request header field ... is not allowed".
 */
describe.runIf(integrationEnabled)('CORS-Preflight: Device-Header', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness();
  });

  afterAll(async () => {
    await h?.close();
  });

  function preflight(origin: string, requestedHeaders: string) {
    return h.app.inject({
      method: 'OPTIONS',
      url: '/api/v1/auth/login',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': requestedHeaders,
      },
    });
  }

  function allowHeaders(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['access-control-allow-headers'];
    return (Array.isArray(raw) ? raw.join(',') : String(raw ?? '')).toLowerCase();
  }

  it('erlaubt alle drei Device-Header für die Tauri-Origin', async () => {
    const response = await preflight(
      'http://tauri.localhost',
      'content-type,x-nexus-device-name,x-nexus-device-platform,x-nexus-device-install',
    );
    expect([200, 204]).toContain(response.statusCode);

    const allowed = allowHeaders(response);
    expect(allowed).toContain('x-nexus-device-name');
    expect(allowed).toContain('x-nexus-device-platform');
    expect(allowed).toContain('x-nexus-device-install');
    expect(response.headers['access-control-allow-origin']).toBe('http://tauri.localhost');
  });

  it('erlaubt die Install-ID auch allein (Desktop-Login-Preflight)', async () => {
    const response = await preflight(
      'http://tauri.localhost',
      'content-type,x-nexus-device-install',
    );
    expect([200, 204]).toContain(response.statusCode);
    expect(allowHeaders(response)).toContain('x-nexus-device-install');
  });

  it('erlaubt die Install-ID für die tauri://-Origin', async () => {
    const response = await preflight('tauri://localhost', 'x-nexus-device-install');
    expect([200, 204]).toContain(response.statusCode);
    expect(allowHeaders(response)).toContain('x-nexus-device-install');
    expect(response.headers['access-control-allow-origin']).toBe('tauri://localhost');
  });

  it('unbekannte Header bleiben nicht erlaubt (keine Wildcard-Regression)', async () => {
    const response = await preflight('http://tauri.localhost', 'content-type,x-evil-header');
    expect([200, 204]).toContain(response.statusCode);

    const allowed = allowHeaders(response);
    expect(allowed).not.toContain('x-evil-header');
    expect(allowed).not.toBe('*');
  });
});
