import { describe, expect, it } from 'vitest';
import {
  ErrorCodes,
  handleSchema,
  loginRequestSchema,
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
