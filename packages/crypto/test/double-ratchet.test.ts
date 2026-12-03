import { describe, expect, it } from 'vitest';
import {
  DoubleRatchetSession,
  bytesToBase64Url,
  createIdentity,
  createInboundSession,
  createOutboundSession,
  deserializeHeader,
  serializeHeader,
  utf8Decode,
  utf8Encode,
} from '../src';
import { bundleFor, createParty, expectBytesEqual, expectCryptoError } from './helpers';

function establish(): {
  alice: DoubleRatchetSession;
  bob: DoubleRatchetSession;
  firstCiphertext: Uint8Array;
} {
  const aliceIdentity = createIdentity();
  const bobParty = createParty();
  const outbound = createOutboundSession({
    identity: aliceIdentity,
    bundle: bundleFor(bobParty),
  });
  const inbound = createInboundSession({
    identity: bobParty.identity,
    signedPrekey: bobParty.signedPrekey,
    oneTimePrekey: bobParty.oneTimePrekeys[0]!,
    initialMessage: outbound.initialMessage,
  });
  const first = outbound.session.encrypt(utf8Encode('erste Nachricht'));
  const plaintext = inbound.session.decrypt(first.header, first.ciphertext);
  expect(utf8Decode(plaintext)).toBe('erste Nachricht');
  return {
    alice: outbound.session,
    bob: inbound.session,
    firstCiphertext: first.ciphertext,
  };
}

describe('Double Ratchet', () => {
  it('überträgt die erste Nachricht und richtet beide Seiten ein', () => {
    const { alice, bob } = establish();
    expect(alice.canSend).toBe(true);
    expect(bob.canSend).toBe(true);
  });

  it('ping-pongt über viele Runden mit neuen Ratchet-Keys', () => {
    const { alice, bob } = establish();
    const seenDh = new Set<string>();

    for (let round = 0; round < 12; round += 1) {
      const fromAlice = alice.encrypt(utf8Encode(`alice-${round}`));
      seenDh.add(bytesToBase64Url(fromAlice.header.dh));
      expect(utf8Decode(bob.decrypt(fromAlice.header, fromAlice.ciphertext))).toBe(
        `alice-${round}`,
      );

      const fromBob = bob.encrypt(utf8Encode(`bob-${round}`));
      seenDh.add(bytesToBase64Url(fromBob.header.dh));
      expect(utf8Decode(alice.decrypt(fromBob.header, fromBob.ciphertext))).toBe(
        `bob-${round}`,
      );
    }

    // Jede Antwort führt einen DH-Ratchet aus → mindestens 4 verschiedene Keys.
    expect(seenDh.size).toBeGreaterThanOrEqual(4);
  });

  it('verarbeitet Nachrichten in falscher Reihenfolge (skipped keys)', () => {
    const { alice, bob } = establish();
    const m1 = alice.encrypt(utf8Encode('eins'));
    const m2 = alice.encrypt(utf8Encode('zwei'));
    const m3 = alice.encrypt(utf8Encode('drei'));

    expect(utf8Decode(bob.decrypt(m2.header, m2.ciphertext))).toBe('zwei');
    expect(utf8Decode(bob.decrypt(m1.header, m1.ciphertext))).toBe('eins');
    expect(utf8Decode(bob.decrypt(m3.header, m3.ciphertext))).toBe('drei');
  });

  it('erkennt Replays (Message-Key ist danach gelöscht)', () => {
    const { alice, bob } = establish();
    const m1 = alice.encrypt(utf8Encode('einmalig'));
    expect(utf8Decode(bob.decrypt(m1.header, m1.ciphertext))).toBe('einmalig');
    expectCryptoError(() => bob.decrypt(m1.header, m1.ciphertext), 'replay');
  });

  it('erkennt manipulierte Ciphertexte', () => {
    const { alice, bob } = establish();
    const m1 = alice.encrypt(utf8Encode('unversehrt'));
    const tampered = new Uint8Array(m1.ciphertext);
    tampered[2] = tampered[2]! ^ 0xff;
    expectCryptoError(() => bob.decrypt(m1.header, tampered), 'authentication_failed');
  });

  it('limitiert übersprungene Nachrichten (DoS-Schutz)', () => {
    const { alice, bob } = establish();
    const first = alice.encrypt(utf8Encode('basis'));
    bob.decrypt(first.header, first.ciphertext);
    const next = alice.encrypt(utf8Encode('weit vorn'));
    // Header-Manipulation: 1500 Nachrichten auslassen
    const forged = { ...next.header, messageNumber: 1500 };
    expectCryptoError(() => bob.decrypt(forged, next.ciphertext), 'skipped_limit');
  });

  it('verweigert dem Responder das Senden vor der ersten Nachricht', () => {
    const aliceIdentity = createIdentity();
    const bobParty = createParty();
    const outbound = createOutboundSession({
      identity: aliceIdentity,
      bundle: bundleFor(bobParty),
    });
    const inbound = createInboundSession({
      identity: bobParty.identity,
      signedPrekey: bobParty.signedPrekey,
      oneTimePrekey: bobParty.oneTimePrekeys[0]!,
      initialMessage: outbound.initialMessage,
    });
    expect(inbound.session.canSend).toBe(false);
    expectCryptoError(() => inbound.session.encrypt(utf8Encode('zu früh')), 'state_error');
  });

  it('überlebt Persistenz (toState/fromState) zwischen Nachrichten', () => {
    const { alice, bob } = establish();

    const m1 = alice.encrypt(utf8Encode('vor der Pause'));
    expect(utf8Decode(bob.decrypt(m1.header, m1.ciphertext))).toBe('vor der Pause');

    // Beide Seiten serialisieren (z. B. in IndexedDB) und laden neu.
    const aliceRestored = DoubleRatchetSession.fromState(alice.toState());
    const bobRestored = DoubleRatchetSession.fromState(bob.toState());

    const m2 = aliceRestored.encrypt(utf8Encode('nach der Pause'));
    expect(utf8Decode(bobRestored.decrypt(m2.header, m2.ciphertext))).toBe('nach der Pause');
    const reply = bobRestored.encrypt(utf8Encode('Antwort'));
    expect(utf8Decode(aliceRestored.decrypt(reply.header, reply.ciphertext))).toBe('Antwort');
  });

  it('erkennt beschädigten State', () => {
    const { alice } = establish();
    const state = alice.toState();
    const corrupted = { ...state, rootKey: 'kein-base64url!!' };
    expectCryptoError(() => DoubleRatchetSession.fromState(corrupted), 'state_error');
  });

  it('serialisiert Header kompakt und verlustfrei', () => {
    const { alice } = establish();
    const message = alice.encrypt(utf8Encode('header-test'));
    const encoded = serializeHeader(message.header);
    expect(encoded.length).toBeLessThanOrEqual(87);
    const decoded = deserializeHeader(encoded);
    expect(decoded.previousChainLength).toBe(message.header.previousChainLength);
    expect(decoded.messageNumber).toBe(message.header.messageNumber);
    expectBytesEqual(decoded.dh, message.header.dh);
    expectBytesEqual(decoded.nonce, message.header.nonce);

    expectCryptoError(
      () => deserializeHeader(bytesToBase64Url(new Uint8Array(10))),
      'invalid_message',
    );
  });
});
