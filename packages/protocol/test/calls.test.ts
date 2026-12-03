import { describe, expect, it } from 'vitest';
import {
  callSchema,
  callsHistoryQuerySchema,
  endCallRequestSchema,
  pushSubscribeRequestSchema,
  wsServerMessageSchema,
} from '../src/index';

const call = {
  id: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
  conversationId: '1f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
  state: 'ringing' as const,
  initiatorUserId: '2f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
  initiatorName: 'Alice',
  startedAt: '2026-01-01T00:00:00.000Z',
  answeredAt: null,
  endedAt: null,
  endReason: null,
};

describe('Call-Schemas', () => {
  it('akzeptiert ein vollständiges Call-DTO', () => {
    expect(callSchema.safeParse(call).success).toBe(true);
  });

  it('lehnt unbekannte Zustände ab', () => {
    expect(callSchema.safeParse({ ...call, state: 'waiting' }).success).toBe(false);
  });

  it('validiert History-Query mit Default-Limit', () => {
    const parsed = callsHistoryQuerySchema.parse({ limit: '25' });
    expect(parsed.limit).toBe(25);
    expect(callsHistoryQuerySchema.parse({}).limit).toBe(50);
    expect(callsHistoryQuerySchema.safeParse({ limit: 101 }).success).toBe(false);
  });

  it('begrenzt den optionalen End-Grund', () => {
    expect(endCallRequestSchema.safeParse({}).success).toBe(true);
    expect(endCallRequestSchema.safeParse({ reason: 'hangup' }).success).toBe(true);
    expect(endCallRequestSchema.safeParse({ reason: '   ' }).success).toBe(false);
  });
});

describe('Call-WS-Events', () => {
  it('akzeptiert call.invite/call.updated/call.ended', () => {
    expect(wsServerMessageSchema.safeParse({ type: 'call.invite', call }).success).toBe(true);
    expect(
      wsServerMessageSchema.safeParse({
        type: 'call.updated',
        call: { ...call, state: 'active', answeredAt: '2026-01-01T00:00:05.000Z' },
      }).success,
    ).toBe(true);
    expect(
      wsServerMessageSchema.safeParse({
        type: 'call.ended',
        callId: call.id,
        reason: 'timeout',
      }).success,
    ).toBe(true);
  });

  it('lehnt call.ended ohne Grund ab', () => {
    expect(wsServerMessageSchema.safeParse({ type: 'call.ended', callId: call.id }).success).toBe(
      false,
    );
  });
});

describe('Push-Schemas', () => {
  it('akzeptiert ein Web-Push-Abonnement', () => {
    const result = pushSubscribeRequestSchema.safeParse({
      endpoint: 'https://push.example/abc',
      keys: { p256dh: 'key', auth: 'secret' },
      userAgent: 'Firefox',
    });
    expect(result.success).toBe(true);
  });

  it('lehnt ungültige Endpoints ab', () => {
    expect(
      pushSubscribeRequestSchema.safeParse({
        endpoint: 'kein-url',
        keys: { p256dh: 'key', auth: 'secret' },
      }).success,
    ).toBe(false);
  });
});
