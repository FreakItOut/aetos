import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Sicherheits-Hinweis bei Login von einem neuen Gerät:
 *  - erstes Gerät/Registrierung → kein Event
 *  - zweites neues Gerät → genau ein `device.new` an das erste Gerät
 *  - Reload/Refresh derselben Install-ID → kein Event
 *  - Web Push wird versucht; Fehler blockieren den Login nicht
 */
describe.runIf(integrationEnabled)('Neues-Gerät-Meldung', () => {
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

  async function connect(token: string) {
    const port = await h.ensureListening();
    const socket = await h.openSocket(
      `ws://127.0.0.1:${port}/ws?ticket=${await h.wsTicket(token)}`,
    );
    await socket.next((message) => message.type === 'hello', 8_000, 'hello');
    return socket;
  }

  const isDeviceNew = (message: Record<string, any>) => message.type === 'device.new';

  it('erstes Gerät (Registrierung) erzeugt kein Event und keinen Push', async () => {
    const pushSpy = vi.spyOn(h.services.push, 'notifyNewDevice').mockResolvedValue(undefined);

    const alice = await h.register('alice', {
      deviceName: 'Laptop',
      installId: 'install-aaaaaaaa',
    });
    const socket = await connect(alice.accessToken);

    await expect(socket.next(isDeviceNew, 800)).rejects.toThrow(/Timeout/);
    expect(pushSpy).not.toHaveBeenCalled();
    socket.close();
    pushSpy.mockRestore();
  });

  it('zweites neues Gerät meldet genau ein Event an das erste Gerät', async () => {
    const pushSpy = vi.spyOn(h.services.push, 'notifyNewDevice').mockResolvedValue(undefined);

    const alice = await h.register('alice', {
      deviceName: 'Laptop',
      installId: 'install-aaaaaaaa',
    });
    const socket = await connect(alice.accessToken);

    const tablet = await h.login('alice', {
      deviceName: 'Tablet',
      installId: 'install-bbbbbbbb',
    });

    const event = await socket.next(isDeviceNew, 8_000, 'device.new');
    expect(event).toMatchObject({
      type: 'device.new',
      deviceId: tablet.deviceId,
      name: 'Tablet',
      platform: 'web',
    });

    // Nur ein Event — kein Duplikat.
    await expect(socket.next(isDeviceNew, 700)).rejects.toThrow(/Timeout/);

    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy.mock.calls[0]![0]).toMatchObject({
      userId: alice.id,
      deviceId: tablet.deviceId,
      deviceName: 'Tablet',
      platform: 'web',
    });

    // Audit ohne Secrets.
    const audits = await h.database.pool.query<{ target: string; meta: unknown }>(
      "select target, meta from audit_log where action = 'device.new_login'",
    );
    expect(audits.rowCount).toBe(1);
    expect(audits.rows[0]?.target).toBe(tablet.deviceId);
    expect(audits.rows[0]?.meta).toMatchObject({ name: 'Tablet', platform: 'web' });
    expect(JSON.stringify(audits.rows[0]?.meta)).not.toContain('install-');

    socket.close();
    pushSpy.mockRestore();
  });

  it('Reload/Login mit derselben Install-ID erzeugt kein Event', async () => {
    const pushSpy = vi.spyOn(h.services.push, 'notifyNewDevice').mockResolvedValue(undefined);

    const alice = await h.register('alice', {
      deviceName: 'Laptop',
      installId: 'install-aaaaaaaa',
    });
    const socket = await connect(alice.accessToken);

    const again = await h.login('alice', {
      deviceName: 'Laptop (umbenannt)',
      installId: 'install-aaaaaaaa',
    });
    expect(again.deviceId).toBe(alice.deviceId);

    await expect(socket.next(isDeviceNew, 800)).rejects.toThrow(/Timeout/);
    expect(pushSpy).not.toHaveBeenCalled();

    socket.close();
    pushSpy.mockRestore();
  });

  it('Token-Refresh erzeugt kein Event', async () => {
    const pushSpy = vi.spyOn(h.services.push, 'notifyNewDevice').mockResolvedValue(undefined);

    const alice = await h.register('alice', {
      deviceName: 'Laptop',
      installId: 'install-aaaaaaaa',
    });
    const socket = await connect(alice.accessToken);

    const refreshed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/refresh',
      headers: { cookie: alice.cookie },
    });
    expect(refreshed.statusCode, refreshed.body).toBe(200);

    await expect(socket.next(isDeviceNew, 800)).rejects.toThrow(/Timeout/);
    expect(pushSpy).not.toHaveBeenCalled();

    socket.close();
    pushSpy.mockRestore();
  });

  it('Push-Fehler blockieren den Login nicht', async () => {
    const pushSpy = vi
      .spyOn(h.services.push, 'notifyNewDevice')
      .mockRejectedValue(new Error('push down'));

    const alice = await h.register('alice', {
      deviceName: 'Laptop',
      installId: 'install-aaaaaaaa',
    });

    await expect(
      h.login('alice', { deviceName: 'Tablet', installId: 'install-bbbbbbbb' }),
    ).resolves.toMatchObject({ id: alice.id });

    expect(pushSpy).toHaveBeenCalledTimes(1);
    pushSpy.mockRestore();
  });
});
