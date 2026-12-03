import { describe, expect, it } from 'vitest';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  computeSafetyNumber,
  createIdentity,
  CryptoError,
  deserializeInitialMessage,
  PROTOCOL_VERSION,
  serializeInitialMessage,
  utf8Decode,
  utf8Encode,
  x3dhInitiate,
  x3dhRespond,
  type PrekeyBundlePublic,
  type X3DHInitialMessage,
} from '../src';
import { bundleFor, createParty, expectBytesEqual, expectCryptoError } from './helpers';

describe('X3DH', () => {
  it('leitet auf beiden Seiten dasselbe Shared Secret und dieselbe AD ab', () => {
    const alice = createIdentity();
    const bob = createParty();
    const bundle = bundleFor(bob);

    const init = x3dhInitiate({ identity: alice, bundle });
    const resp = x3dhRespond({
      identity: bob.identity,
      signedPrekey: bob.signedPrekey,
      oneTimePrekey: bob.oneTimePrekeys[0]!,
      initialMessage: init.initialMessage,
    });

    expectBytesEqual(init.sharedSecret, resp.sharedSecret);
    expectBytesEqual(init.associatedData, resp.associatedData);
    expect(init.sharedSecret.length).toBe(32);
    expect(init.initialMessage.oneTimePrekeyId).toBe(bob.oneTimePrekeys[0]!.id);
    expect(init.initialMessage.signedPrekeyId).toBe(bob.signedPrekey.id);
  });

  it('funktioniert auch ohne One-Time-Prekey', () => {
    const alice = createIdentity();
    const bob = createParty();
    const bundle = bundleFor(bob, { withOpk: false });

    const init = x3dhInitiate({ identity: alice, bundle });
    const resp = x3dhRespond({
      identity: bob.identity,
      signedPrekey: bob.signedPrekey,
      oneTimePrekey: null,
      initialMessage: init.initialMessage,
    });

    expectBytesEqual(init.sharedSecret, resp.sharedSecret);
    expect(init.initialMessage.oneTimePrekeyId).toBeNull();
  });

  it('verweigert ein Bundle mit gefälschter Signed-Prekey-Signatur', () => {
    const alice = createIdentity();
    const bob = createParty();
    const bundle = bundleFor(bob);
    const badSignature = new Uint8Array(bundle.signedPrekey.signature);
    badSignature[5] = badSignature[5]! ^ 0xff;
    const tampered: PrekeyBundlePublic = {
      ...bundle,
      signedPrekey: { ...bundle.signedPrekey, signature: badSignature },
    };

    expectCryptoError(
      () => x3dhInitiate({ identity: alice, bundle: tampered }),
      'invalid_signature',
    );
  });

  it('verweigert eine fremde/bereits verbrauchte One-Time-Prekey', () => {
    const alice = createIdentity();
    const bob = createParty();
    const init = x3dhInitiate({ identity: alice, bundle: bundleFor(bob) });

    expectCryptoError(
      () =>
        x3dhRespond({
          identity: bob.identity,
          signedPrekey: bob.signedPrekey,
          oneTimePrekey: bob.oneTimePrekeys[1]!,
          initialMessage: init.initialMessage,
        }),
      'missing_prekey',
    );
  });

  it('bindet den Signing-Key in die Associated Data ein', () => {
    const alice = createIdentity();
    const bob = createParty();
    const init = x3dhInitiate({ identity: alice, bundle: bundleFor(bob) });

    const tamperedMessage = {
      ...init.initialMessage,
      identitySigningPublicKey: createIdentity().signingPublicKey,
    };
    const resp = x3dhRespond({
      identity: bob.identity,
      signedPrekey: bob.signedPrekey,
      oneTimePrekey: bob.oneTimePrekeys[0]!,
      initialMessage: tamperedMessage,
    });

    // Abweichende AD → die erste AEAD-Nachricht kann nicht authentifiziert werden.
    expect(Array.from(resp.associatedData)).not.toEqual(Array.from(init.associatedData));
    expect(Array.from(resp.sharedSecret)).toEqual(Array.from(init.sharedSecret));
  });

  it('erzeugt beidseitig identische Safety Numbers', () => {
    const alice = createIdentity();
    const bob = createParty();
    const bundle = bundleFor(bob);
    const init = x3dhInitiate({ identity: alice, bundle });

    const aliceNumber = computeSafetyNumber(
      alice.signingPublicKey,
      bundle.identitySigningPublicKey,
    );
    const bobNumber = computeSafetyNumber(
      bob.identity.signingPublicKey,
      init.initialMessage.identitySigningPublicKey,
    );
    expect(aliceNumber).toBe(bobNumber);
  });
});

// ── X3DH-Initial-Message-Serialisierung (opaker Envelope-Blob) ─────────

describe('X3DH-Initial-Message-Serialisierung', () => {
  function sampleInitialMessage(): X3DHInitialMessage {
    const alice = createIdentity();
    const bob = createParty();
    return x3dhInitiate({ identity: alice, bundle: bundleFor(bob) }).initialMessage;
  }

  /** Wire-Form (JSON) herauslösen, um einzelne Felder zu manipulieren. */
  function toWire(message: X3DHInitialMessage): Record<string, unknown> {
    return JSON.parse(utf8Decode(base64UrlToBytes(serializeInitialMessage(message)))) as Record<
      string,
      unknown
    >;
  }

  function fromWire(wire: Record<string, unknown>): string {
    return bytesToBase64Url(utf8Encode(JSON.stringify(wire)));
  }

  it('Roundtrip: serialize → deserialize liefert identische Nachricht', () => {
    const message = sampleInitialMessage();
    const encoded = serializeInitialMessage(message);

    expect(typeof encoded).toBe('string');
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/); // unpadded base64url

    const decoded = deserializeInitialMessage(encoded);
    expectBytesEqual(decoded.identityDhPublicKey, message.identityDhPublicKey);
    expectBytesEqual(decoded.identitySigningPublicKey, message.identitySigningPublicKey);
    expectBytesEqual(decoded.ephemeralPublicKey, message.ephemeralPublicKey);
    expect(decoded.signedPrekeyId).toBe(message.signedPrekeyId);
    expect(decoded.oneTimePrekeyId).toBe(message.oneTimePrekeyId);
  });

  it('Roundtrip ohne One-Time-Prekey (oneTimePrekeyId = null)', () => {
    const alice = createIdentity();
    const bob = createParty();
    const message = x3dhInitiate({
      identity: alice,
      bundle: bundleFor(bob, { withOpk: false }),
    }).initialMessage;
    expect(message.oneTimePrekeyId).toBeNull();

    const decoded = deserializeInitialMessage(serializeInitialMessage(message));
    expect(decoded.oneTimePrekeyId).toBeNull();
  });

  it('Wire-Format: base64url(utf8(JSON)) mit version und base64url-Schlüsseln (32/32/32)', () => {
    const message = sampleInitialMessage();
    const wire = toWire(message);

    expect(wire['version']).toBe(PROTOCOL_VERSION);
    expect(typeof wire['identityDhPublicKey']).toBe('string');
    expect(typeof wire['identitySigningPublicKey']).toBe('string');
    expect(typeof wire['ephemeralPublicKey']).toBe('string');
    expect(base64UrlToBytes(wire['identityDhPublicKey'] as string).length).toBe(32);
    expect(base64UrlToBytes(wire['identitySigningPublicKey'] as string).length).toBe(32);
    expect(base64UrlToBytes(wire['ephemeralPublicKey'] as string).length).toBe(32);
    expect(typeof wire['signedPrekeyId']).toBe('number');
  });

  it('kaputtes base64url → CryptoError invalid_message', () => {
    expectCryptoError(() => deserializeInitialMessage('!!!kein-base64url!!!'), 'invalid_message');
    expectCryptoError(() => deserializeInitialMessage('A'), 'invalid_message');
    // gültiges base64url, aber kein JSON
    expectCryptoError(
      () => deserializeInitialMessage(bytesToBase64Url(utf8Encode('nicht json'))),
      'invalid_message',
    );
    // abgeschnittener Blob
    const truncated = serializeInitialMessage(sampleInitialMessage()).slice(0, 12);
    expectCryptoError(() => deserializeInitialMessage(truncated), 'invalid_message');
    // leer
    expectCryptoError(() => deserializeInitialMessage(''), 'invalid_message');
    // CryptoError-Typ
    try {
      deserializeInitialMessage('!!!');
      expect.unreachable('hätte werfen müssen');
    } catch (error) {
      expect(error).toBeInstanceOf(CryptoError);
      expect((error as CryptoError).code).toBe('invalid_message');
    }
  });

  it('falsche Feldlängen (32/32/32) → CryptoError invalid_message', () => {
    const message = sampleInitialMessage();

    for (const field of [
      'identityDhPublicKey',
      'identitySigningPublicKey',
      'ephemeralPublicKey',
    ] as const) {
      const wire = toWire(message);
      wire[field] = bytesToBase64Url(new Uint8Array(31)); // ein Byte zu kurz
      expectCryptoError(() => deserializeInitialMessage(fromWire(wire)), 'invalid_message');

      const wireTooLong = toWire(message);
      wireTooLong[field] = bytesToBase64Url(new Uint8Array(33)); // ein Byte zu lang
      expectCryptoError(() => deserializeInitialMessage(fromWire(wireTooLong)), 'invalid_message');

      const wireBadB64 = toWire(message);
      wireBadB64[field] = '!!!'; // kaputtes base64url im Feld
      expectCryptoError(() => deserializeInitialMessage(fromWire(wireBadB64)), 'invalid_message');
    }
  });

  it('unbekannte Version → CryptoError invalid_message', () => {
    const message = sampleInitialMessage();

    const future = toWire(message);
    future['version'] = PROTOCOL_VERSION + 1;
    expectCryptoError(() => deserializeInitialMessage(fromWire(future)), 'invalid_message');

    const missing = toWire(message);
    delete missing['version'];
    expectCryptoError(() => deserializeInitialMessage(fromWire(missing)), 'invalid_message');

    const wrongType = toWire(message);
    wrongType['version'] = '1';
    expectCryptoError(() => deserializeInitialMessage(fromWire(wrongType)), 'invalid_message');
  });

  it('fehlende Felder / falsche Typen → CryptoError invalid_message', () => {
    const message = sampleInitialMessage();

    const noEphemeral = toWire(message);
    delete noEphemeral['ephemeralPublicKey'];
    expectCryptoError(() => deserializeInitialMessage(fromWire(noEphemeral)), 'invalid_message');

    const badOneTime = toWire(message);
    badOneTime['oneTimePrekeyId'] = '1';
    expectCryptoError(() => deserializeInitialMessage(fromWire(badOneTime)), 'invalid_message');

    const negative = toWire(message);
    negative['signedPrekeyId'] = -1;
    expectCryptoError(() => deserializeInitialMessage(fromWire(negative)), 'invalid_message');
  });

  it('serializeInitialMessage validiert 32-Byte-Schlüssel', () => {
    const message = sampleInitialMessage();
    expectCryptoError(
      () => serializeInitialMessage({ ...message, ephemeralPublicKey: new Uint8Array(16) }),
      'invalid_message',
    );
  });
});
