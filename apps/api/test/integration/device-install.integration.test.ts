import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Stabile Installations-ID (`x-nexus-device-install`): Zwei Browser mit gleichem
 * Name+Plattform dürfen NICHT dasselbe Server-Gerät bekommen — sonst teilen sie
 * sich eine Device-ID mit unterschiedlichen E2EE-Identitäten (Auth-Fehler).
 * Ohne Header bleibt der Legacy-Fallback (Name+Plattform).
 */
describe.runIf(integrationEnabled)('Geräteidentität: Installations-ID', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness();
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('gleiche Install-ID → dasselbe Gerät (Name/Plattform aktualisiert)', async () => {
    const first = await h.register('alice', {
      deviceName: 'Chrome (Web)',
      installId: 'install-aaaaaaaa',
    });
    const second = await h.login('alice', {
      deviceName: 'Chrome (Web)',
      installId: 'install-aaaaaaaa',
    });
    expect(second.deviceId).toBe(first.deviceId);

    // Umbenennen derselben Installation bleibt dasselbe Gerät.
    const renamed = await h.login('alice', {
      deviceName: 'Chrome (Umbenannt)',
      installId: 'install-aaaaaaaa',
    });
    expect(renamed.deviceId).toBe(first.deviceId);

    const devices = await h.get('/api/v1/devices', first.accessToken);
    expect(devices.status, JSON.stringify(devices.body)).toBe(200);
    expect(devices.body.devices).toHaveLength(1);
    expect(devices.body.devices[0].id).toBe(first.deviceId);
    expect(devices.body.devices[0].name).toBe('Chrome (Umbenannt)');
  });

  it('neue Install-ID mit gleichem Name+Plattform → neues Gerät', async () => {
    const first = await h.register('alice', {
      deviceName: 'Chrome (Web)',
      installId: 'install-aaaaaaaa',
    });
    const second = await h.login('alice', {
      deviceName: 'Chrome (Web)',
      installId: 'install-bbbbbbbb',
    });
    expect(second.deviceId).not.toBe(first.deviceId);

    const devices = await h.get('/api/v1/devices', first.accessToken);
    expect(devices.status).toBe(200);
    expect(devices.body.devices).toHaveLength(2);
    expect(new Set(devices.body.devices.map((d: { id: string }) => d.id))).toEqual(
      new Set([first.deviceId, second.deviceId]),
    );
  });

  it('ohne Install-ID bleibt der Legacy-Fallback (Name+Plattform)', async () => {
    const first = await h.register('bob', { deviceName: 'Firefox' });
    const second = await h.login('bob', { deviceName: 'Firefox' });
    expect(second.deviceId).toBe(first.deviceId);

    const third = await h.login('bob', { deviceName: 'Anderer Browser' });
    expect(third.deviceId).not.toBe(first.deviceId);
  });

  it('ungültige Install-ID wird ignoriert (nicht gespeichert)', async () => {
    const first = await h.register('carol', {
      deviceName: 'Chrome (Web)',
      installId: 'zu-kurz',
    });
    const stored = await h.database.pool.query<{ install_id: string | null }>(
      'select install_id from devices where id = $1',
      [first.deviceId],
    );
    expect(stored.rows[0]?.install_id ?? null).toBeNull();

    // Auch eine andere ungültige ID fällt auf den Legacy-Fallback zurück.
    const second = await h.login('carol', {
      deviceName: 'Chrome (Web)',
      installId: 'bad$id!!',
    });
    expect(second.deviceId).toBe(first.deviceId);
  });

  it('parallele Logins mit gleicher Install-ID erzeugen genau ein aktives Gerät', async () => {
    const first = await h.register('erin', {
      deviceName: 'Chrome (Web)',
      installId: 'install-eeeeeeee',
    });

    const [a, b] = await Promise.all([
      h.login('erin', { deviceName: 'Chrome (Web)', installId: 'install-ffffffff' }),
      h.login('erin', { deviceName: 'Chrome (Web)', installId: 'install-ffffffff' }),
    ]);
    expect(a.deviceId).toBe(b.deviceId);

    // Beide Sessions sind nutzbar.
    const [meA, meB] = await Promise.all([
      h.get('/api/v1/me', a.accessToken),
      h.get('/api/v1/me', b.accessToken),
    ]);
    expect(meA.status).toBe(200);
    expect(meB.status).toBe(200);

    // Genau eine aktive Geräte-Row für (user, installId).
    const rows = await h.database.pool.query<{ id: string }>(
      'select id from devices where user_id = $1 and install_id = $2 and revoked_at is null',
      [first.id, 'install-ffffffff'],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0]?.id).toBe(a.deviceId);
  });

  it('widerrufenes Gerät wird mit derselben Install-ID nicht wiederverwendet', async () => {
    const first = await h.register('dave', {
      deviceName: 'Chrome (Web)',
      installId: 'install-cccccccc',
    });
    const second = await h.login('dave', {
      deviceName: 'Chrome (Web)',
      installId: 'install-dddddddd',
    });
    expect(second.deviceId).not.toBe(first.deviceId);

    const revoked = await h.post(`/api/v1/devices/${first.deviceId}/revoke`, second.accessToken);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    const again = await h.login('dave', {
      deviceName: 'Chrome (Web)',
      installId: 'install-cccccccc',
    });
    expect(again.deviceId).not.toBe(first.deviceId);
  });
});
