import { describe, expect, it } from 'vitest';
import { wsServerMessageSchema } from '../src/index';

const deviceNew = {
  type: 'device.new',
  deviceId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
  name: 'Firefox auf Laptop',
  platform: 'web',
  at: '2026-01-01T00:00:00.000Z',
};

describe('device.new WS-Event', () => {
  it('akzeptiert ein vollständiges Event', () => {
    const parsed = wsServerMessageSchema.safeParse(deviceNew);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toMatchObject({ type: 'device.new', platform: 'web' });
    }
  });

  it('lehnt unbekannte Plattformen ab', () => {
    expect(wsServerMessageSchema.safeParse({ ...deviceNew, platform: 'toaster' }).success).toBe(
      false,
    );
  });

  it('verlangt Gerätename und gültige UUID', () => {
    expect(wsServerMessageSchema.safeParse({ ...deviceNew, name: undefined }).success).toBe(false);
    expect(wsServerMessageSchema.safeParse({ ...deviceNew, deviceId: 'nope' }).success).toBe(false);
  });
});
