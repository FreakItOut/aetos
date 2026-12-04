import { describe, expect, it } from 'vitest';
import {
  ErrorCodes,
  adminAuditActionFilterSchema,
  adminAuditQuerySchema,
  adminAuditResponseSchema,
  archiveConversationResponseSchema,
  conversationPinsResponseSchema,
  favoriteConversationResponseSchema,
  handleSchema,
  listConversationsQuerySchema,
  loginRequestSchema,
  pinMessageResponseSchema,
  messageEnvelopeSchema,
  messageSchema,
  passwordSchema,
  registerRequestSchema,
  wsClientMessageSchema,
  wsServerMessageSchema,
} from '../src/index';

describe('handleSchema', () => {
  it('normalisiert auf Kleinschreibung', () => {
    expect(handleSchema.parse('  Alice_01 ')).toBe('alice_01');
  });

  it.each(['ab', 'a', '', '-alice', 'alice-', 'al ice', 'a'.repeat(33)])(
    'lehnt ungültigen Handle ab: %j',
    (value) => {
      expect(handleSchema.safeParse(value).success).toBe(false);
    },
  );

  it.each(['abc', 'alice.01', 'a_b-c', 'x12'])('akzeptiert %j', (value) => {
    expect(handleSchema.safeParse(value).success).toBe(true);
  });
});

describe('registerRequestSchema', () => {
  it('erlaubt passwortlose Registrierung (Passkey-only)', () => {
    const result = registerRequestSchema.safeParse({
      handle: 'alice',
      displayName: 'Alice',
    });
    expect(result.success).toBe(true);
  });

  it('lehnt zu kurzes Passwort ab', () => {
    const result = registerRequestSchema.safeParse({
      handle: 'alice',
      displayName: 'Alice',
      password: 'kurz',
    });
    expect(result.success).toBe(false);
    expect(passwordSchema.safeParse('kurz').success).toBe(false);
  });

  it('trimmt displayName und lehnt leeren Namen ab', () => {
    const ok = registerRequestSchema.safeParse({
      handle: 'alice',
      displayName: '  Alice  ',
    });
    expect(ok.success && ok.data.displayName).toBe('Alice');
    expect(registerRequestSchema.safeParse({ handle: 'alice', displayName: '   ' }).success).toBe(
      false,
    );
  });
});

describe('loginRequestSchema', () => {
  it('braucht Handle und nicht-leeres Passwort', () => {
    expect(loginRequestSchema.safeParse({ handle: 'alice', password: '' }).success).toBe(false);
    // Beim Login ist jede nicht-leere Eingabe erlaubt (Bestandskonten mit
    // schwächeren Alt-Passwörtern); die Policy greift bei der Registrierung.
    expect(loginRequestSchema.safeParse({ handle: 'alice', password: 'x' }).success).toBe(true);
    expect(loginRequestSchema.safeParse({ handle: '', password: 'x' }).success).toBe(false);
    expect(loginRequestSchema.safeParse({ handle: 'alice', password: 'geheim-1234' }).success).toBe(
      true,
    );
  });
});

describe('WS-Schemas', () => {
  it('akzeptiert gültige Client-Nachrichten', () => {
    expect(wsClientMessageSchema.safeParse({ type: 'presence.set', status: 'idle' }).success).toBe(
      true,
    );
    expect(
      wsClientMessageSchema.safeParse({ type: 'presence.subscribe', userIds: [] }).success,
    ).toBe(true);
    expect(wsClientMessageSchema.safeParse({ type: 'ping' }).success).toBe(true);
  });

  it('verbietet Clients den Status offline', () => {
    const result = wsClientMessageSchema.safeParse({ type: 'presence.set', status: 'offline' });
    expect(result.success).toBe(false);
  });

  it('lehnt unbekannte Server-Nachrichten ab', () => {
    expect(wsServerMessageSchema.safeParse({ type: 'msg.new', x: 1 }).success).toBe(false);
    expect(
      wsServerMessageSchema.safeParse({
        type: 'hello',
        protocol: 1,
        serverTime: new Date().toISOString(),
        userId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
        deviceId: null,
        sessionId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
      }).success,
    ).toBe(true);
  });

  it('exportiert stabile Fehlercodes', () => {
    expect(ErrorCodes.UNAUTHORIZED).toBe('unauthorized');
  });
});
describe('messageEnvelopeSchema (prekeyMessage)', () => {
  const base = {
    recipientDeviceId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
    header: null,
    ciphertext: 'AAAA',
  };

  it('akzeptiert ein Envelope ohne prekeyMessage', () => {
    const result = messageEnvelopeSchema.safeParse(base);
    expect(result.success).toBe(true);
  });

  it('akzeptiert prekeyMessage = null', () => {
    const result = messageEnvelopeSchema.safeParse({ ...base, prekeyMessage: null });
    expect(result.success).toBe(true);
  });

  it('akzeptiert ein base64url prekeyMessage', () => {
    const result = messageEnvelopeSchema.safeParse({
      ...base,
      prekeyMessage: 'eyJ2ZXJzaW9uIjoxfQ',
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.prekeyMessage).toBe('eyJ2ZXJzaW9uIjoxfQ');
  });

  it('lehnt kaputtes base64url in prekeyMessage ab', () => {
    expect(messageEnvelopeSchema.safeParse({ ...base, prekeyMessage: '!!!' }).success).toBe(false);
    expect(messageEnvelopeSchema.safeParse({ ...base, prekeyMessage: 42 }).success).toBe(false);
  });
});

describe('messageSchema.envelope.prekeyMessage', () => {
  const message = {
    id: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
    seq: 1,
    conversationId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
    senderUserId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
    senderDeviceId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e',
    kind: 'text',
    replyToMessageId: null,
    threadRootId: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    editedAt: null,
    attachmentIds: [],
    envelope: {
      header: null,
      ciphertext: 'AAAA',
      groupPayload: null,
      epoch: null,
      prekeyMessage: null,
    },
  };

  it('liefert prekeyMessage explizit als null aus', () => {
    const result = messageSchema.safeParse(message);
    expect(result.success).toBe(true);
    expect(result.success && result.data.envelope?.prekeyMessage).toBeNull();
  });

  it('liefert ein gesetztes prekeyMessage aus', () => {
    const result = messageSchema.safeParse({
      ...message,
      envelope: { ...message.envelope, prekeyMessage: 'eyJ2ZXJzaW9uIjoxfQ' },
    });
    expect(result.success).toBe(true);
    expect(result.success && result.data.envelope?.prekeyMessage).toBe('eyJ2ZXJzaW9uIjoxfQ');
  });

  it('lehnt ein Envelope ohne prekeyMessage-Feld ab (Server liefert es immer)', () => {
    const { prekeyMessage: _omit, ...envelope } = message.envelope;
    const result = messageSchema.safeParse({ ...message, envelope });
    expect(result.success).toBe(false);
  });
});

describe('Chat-Organisation (Pins, Favoriten, Archiv)', () => {
  const messageId = '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e';
  const userId = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

  it('validiert Pin-Listen', () => {
    expect(
      conversationPinsResponseSchema.safeParse({
        pins: [{ messageId, pinnedByUserId: userId, createdAt: '2026-01-01T00:00:00.000Z' }],
      }).success,
    ).toBe(true);
    expect(conversationPinsResponseSchema.safeParse({ pins: [] }).success).toBe(true);
    expect(
      conversationPinsResponseSchema.safeParse({
        pins: [{ messageId: 'kein-uuid', pinnedByUserId: userId, createdAt: 'x' }],
      }).success,
    ).toBe(false);
  });

  it('validiert Antwortformen', () => {
    expect(pinMessageResponseSchema.safeParse({ pinned: true }).success).toBe(true);
    expect(favoriteConversationResponseSchema.safeParse({ favorite: false }).success).toBe(true);
    expect(archiveConversationResponseSchema.safeParse({ archived: true }).success).toBe(true);
  });

  it('parst includeArchived und defaultet auf false', () => {
    expect(listConversationsQuerySchema.parse({}).includeArchived).toBe(false);
    expect(listConversationsQuerySchema.parse({ includeArchived: 'true' }).includeArchived).toBe(
      true,
    );
    expect(listConversationsQuerySchema.parse({ includeArchived: true }).includeArchived).toBe(
      true,
    );
    expect(listConversationsQuerySchema.parse({ includeArchived: 'false' }).includeArchived).toBe(
      false,
    );
  });

  it('akzeptiert das Pin-WebSocket-Event', () => {
    expect(
      wsServerMessageSchema.safeParse({
        type: 'conversation.pins.updated',
        conversationId: messageId,
        messageId,
        pinned: true,
      }).success,
    ).toBe(true);
  });
});

describe('adminAuditQuerySchema', () => {
  it('setzt den Default-Limit auf 50', () => {
    const query = adminAuditQuerySchema.parse({});
    expect(query.limit).toBe(50);
    expect(query.before).toBeUndefined();
    expect(query.action).toBeUndefined();
  });

  it('akzeptiert Limit-Grenzen 1 und 200, lehnt 0 und 201 ab', () => {
    expect(adminAuditQuerySchema.safeParse({ limit: '1' }).success).toBe(true);
    expect(adminAuditQuerySchema.safeParse({ limit: '200' }).success).toBe(true);
    expect(adminAuditQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(adminAuditQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(adminAuditQuerySchema.safeParse({ limit: '1.5' }).success).toBe(false);
  });

  it('coerced before zu einer positiven Ganzzahl', () => {
    const parsed = adminAuditQuerySchema.parse({ before: '42' });
    expect(parsed.before).toBe(42);
    expect(adminAuditQuerySchema.safeParse({ before: '0' }).success).toBe(false);
    expect(adminAuditQuerySchema.safeParse({ before: 'abc' }).success).toBe(false);
  });

  it.each(['user.login', 'session.*', 'admin.user.passkeys.revoke'])(
    'akzeptiert den Aktionsfilter %j',
    (action) => {
      expect(adminAuditActionFilterSchema.safeParse(action).success).toBe(true);
    },
  );

  it.each(['', '*', 'session*foo', 'session.**', ' user.login '])(
    'lehnt den Aktionsfilter %j nach dem Trimmen ab, wenn er ungültig ist',
    (action) => {
      const result = adminAuditActionFilterSchema.safeParse(action);
      // Nur der getrimmte exakte Wert ist gültig.
      expect(result.success).toBe(action.trim() === 'user.login');
    },
  );

  it('validiert actorUserId als UUID', () => {
    expect(
      adminAuditQuerySchema.safeParse({ actorUserId: '8f14e45f-ceea-467a-9f5c-3a1a2b3c4d5e' })
        .success,
    ).toBe(true);
    expect(adminAuditQuerySchema.safeParse({ actorUserId: 'kein-uuid' }).success).toBe(false);
  });

  it('akzeptiert ISO-Zeitstempel und lehnt from > to ab', () => {
    expect(
      adminAuditQuerySchema.safeParse({
        from: '2026-01-01T00:00:00Z',
        to: '2026-01-02T00:00:00.000Z',
      }).success,
    ).toBe(true);
    expect(
      adminAuditQuerySchema.safeParse({
        from: '2026-01-02T00:00:00Z',
        to: '2026-01-01T00:00:00Z',
      }).success,
    ).toBe(false);
    expect(adminAuditQuerySchema.safeParse({ from: 'gestern' }).success).toBe(false);
  });

  it('liefert die erwartete Antwortform', () => {
    const entry = {
      id: 7,
      action: 'user.login',
      actorUserId: null,
      actorHandle: null,
      target: null,
      ip: '127.0.0.1',
      meta: { ok: true },
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    expect(adminAuditResponseSchema.safeParse({ entries: [entry], nextBefore: 7 }).success).toBe(
      true,
    );
    expect(adminAuditResponseSchema.safeParse({ entries: [entry], nextBefore: null }).success).toBe(
      true,
    );
  });
});
