import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DeviceNotifier } from '../../src/services/device-notifier';
import type { GatewayEvent } from '../../src/ws/pubsub';

function createFixture(options: { pushError?: boolean; eventError?: boolean } = {}) {
  const published: GatewayEvent[] = [];
  const pushes: Array<Record<string, unknown>> = [];
  const logs: Array<{ obj: unknown; msg: string }> = [];

  const notifier = new DeviceNotifier({
    events: {
      publishGatewayEvent: async (event) => {
        if (options.eventError) throw new Error('redis down');
        published.push(event);
      },
    },
    push: {
      notifyNewDevice: async (input) => {
        if (options.pushError) throw new Error('push down');
        pushes.push(input as unknown as Record<string, unknown>);
      },
    },
    log: { warn: (obj, msg) => logs.push({ obj, msg: msg ?? '' }) },
  });

  return { notifier, published, pushes, logs };
}

const login = () => ({
  userId: randomUUID(),
  deviceId: randomUUID(),
  name: 'Tablet',
  platform: 'web' as const,
  at: new Date('2026-01-01T00:00:00.000Z'),
});

describe('DeviceNotifier', () => {
  it('publiziert device.new an die übrigen Geräte (ohne das neue Gerät)', async () => {
    const f = createFixture();
    const input = login();

    await f.notifier.announceNewLogin(input);

    expect(f.published).toHaveLength(1);
    expect(f.published[0]).toMatchObject({
      type: 'device',
      variant: 'new',
      deviceId: input.deviceId,
      name: 'Tablet',
      platform: 'web',
      at: '2026-01-01T00:00:00.000Z',
      userIds: [input.userId],
      excludeDeviceId: input.deviceId,
    });
    expect(f.pushes).toEqual([
      {
        userId: input.userId,
        deviceId: input.deviceId,
        deviceName: 'Tablet',
        platform: 'web',
      },
    ]);
  });

  it('blockiert nie: Push-Fehler werden nur geloggt', async () => {
    const f = createFixture({ pushError: true });
    await expect(f.notifier.announceNewLogin(login())).resolves.toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(f.published).toHaveLength(1);
    expect(f.logs).toHaveLength(1);
  });

  it('blockiert nie: WS-Fehler werden nur geloggt, Push läuft trotzdem', async () => {
    const f = createFixture({ eventError: true });
    await expect(f.notifier.announceNewLogin(login())).resolves.toBeUndefined();
    expect(f.pushes).toHaveLength(1);
    expect(f.logs.length).toBeGreaterThanOrEqual(1);
  });
});
