import { describe, expect, it } from 'vitest';
import {
  SenderKeyState,
  createIdentity,
  senderKeyMessageFromJson,
  senderKeyMessageToJson,
  utf8Decode,
  utf8Encode,
} from '../src';
import { expectCryptoError } from './helpers';

describe('Sender Keys (Gruppen)', () => {
  it('verteilt einen Sender Key und verschlüsselt für die Gruppe', () => {
    const alice = SenderKeyState.create({ groupId: 'gruppe-1', epoch: 0 });
    const distribution = alice.toDistribution();
    const bob = SenderKeyState.fromDistribution(distribution);
    const carol = SenderKeyState.fromDistribution(distribution);

    const message = alice.encrypt(utf8Encode('Hallo Gruppe'));
    expect(utf8Decode(bob.decrypt(message))).toBe('Hallo Gruppe');
    expect(utf8Decode(carol.decrypt(message))).toBe('Hallo Gruppe');
  });

  it('verarbeitet Nachrichten in falscher Reihenfolge', () => {
    const alice = SenderKeyState.create({ groupId: 'gruppe-1', epoch: 0 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const first = alice.encrypt(utf8Encode('eins'));
    const second = alice.encrypt(utf8Encode('zwei'));
    const third = alice.encrypt(utf8Encode('drei'));

    expect(utf8Decode(bob.decrypt(third))).toBe('drei');
    expect(utf8Decode(bob.decrypt(first))).toBe('eins');
    expect(utf8Decode(bob.decrypt(second))).toBe('zwei');
  });

  it('erkennt Replays', () => {
    const alice = SenderKeyState.create({ groupId: 'g', epoch: 0 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const message = alice.encrypt(utf8Encode('einmal'));
    expect(utf8Decode(bob.decrypt(message))).toBe('einmal');
    expectCryptoError(() => bob.decrypt(message), 'replay');
  });

  it('erkennt Manipulation und fremde Signaturen', () => {
    const alice = SenderKeyState.create({ groupId: 'g', epoch: 0 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const message = alice.encrypt(utf8Encode('original'));

    const tamperedCiphertext = new Uint8Array(message.ciphertext);
    tamperedCiphertext[0] = tamperedCiphertext[0]! ^ 0xff;
    expectCryptoError(
      () => bob.decrypt({ ...message, ciphertext: tamperedCiphertext }),
      'invalid_signature',
    );

    const tamperedSig = new Uint8Array(message.signature);
    tamperedSig[0] = tamperedSig[0]! ^ 0xff;
    expectCryptoError(
      () => bob.decrypt({ ...message, signature: tamperedSig }),
      'invalid_signature',
    );
  });

  it('lehnt Nachrichten aus einer falschen Epoche ab', () => {
    const epoch0 = SenderKeyState.create({ groupId: 'g', epoch: 0 });
    const epoch1 = SenderKeyState.create({ groupId: 'g', epoch: 1 });
    const receiver = SenderKeyState.fromDistribution(epoch1.toDistribution());
    const message = epoch0.encrypt(utf8Encode('alte Epoche'));
    expectCryptoError(() => receiver.decrypt(message), 'unknown_epoch');
  });

  it('verhindert Verschlüsselung auf der Empfängerseite', () => {
    const alice = SenderKeyState.create({ groupId: 'g', epoch: 0 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    expectCryptoError(() => bob.encrypt(utf8Encode('darf nicht')), 'state_error');
  });

  it('überlebt Persistenz (toState/fromState)', () => {
    const alice = SenderKeyState.create({ groupId: 'g', epoch: 2 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const first = alice.encrypt(utf8Encode('vor Pause'));
    expect(utf8Decode(bob.decrypt(first))).toBe('vor Pause');

    const aliceRestored = SenderKeyState.fromState(alice.toState());
    const bobRestored = SenderKeyState.fromState(bob.toState());
    const second = aliceRestored.encrypt(utf8Encode('nach Pause'));
    expect(utf8Decode(bobRestored.decrypt(second))).toBe('nach Pause');
  });

  it('serialisiert Nachrichten als JSON (Wire-Format)', () => {
    const alice = SenderKeyState.create({ groupId: 'g', epoch: 0 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const message = alice.encrypt(utf8Encode('wire'));
    const json = senderKeyMessageToJson(message);
    const restored = senderKeyMessageFromJson(json);
    expect(utf8Decode(bob.decrypt(restored))).toBe('wire');
  });

  it('gruppenfremde Nachrichten werden abgewiesen', () => {
    const alice = SenderKeyState.create({ groupId: 'gruppe-a', epoch: 0 });
    const bob = SenderKeyState.create({ groupId: 'gruppe-b', epoch: 0 });
    const message = alice.encrypt(utf8Encode('falsche Gruppe'));
    expectCryptoError(() => bob.decrypt(message), 'invalid_message');
  });

  it('besteht einen Simulationslauf mit drei Mitgliedern', () => {
    const identity = createIdentity(); // nur zur Sicherheit: keine Abhängigkeit
    expect(identity.signingPublicKey.length).toBe(32);

    const alice = SenderKeyState.create({ groupId: 'team', epoch: 1 });
    const bob = SenderKeyState.fromDistribution(alice.toDistribution());
    const carol = SenderKeyState.fromDistribution(alice.toDistribution());

    const messages = Array.from({ length: 20 }, (_, index) =>
      alice.encrypt(utf8Encode(`nachricht-${index}`)),
    );
    for (const member of [bob, carol]) {
      messages.forEach((message, index) => {
        expect(utf8Decode(member.decrypt(message))).toBe(`nachricht-${index}`);
      });
    }
  });
});
