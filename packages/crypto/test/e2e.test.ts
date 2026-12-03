import { describe, expect, it } from 'vitest';
import type { PrekeyBundle } from '@nexus/protocol';
import {
  DoubleRatchetSession,
  MemoryStore,
  NexusKeyStore,
  SenderKeyState,
  createIdentity,
  createInboundSession,
  createOutboundSession,
  deviceKeyUploadToApi,
  generateMasterKey,
  generateOneTimePrekeys,
  generateSignedPrekey,
  prekeyBundleFromApi,
  utf8Decode,
  utf8Encode,
} from '../src';

/**
 * Ende-zu-Ende-Simulation: Zwei Geräte tauschen über einen „Server", der
 * ausschließlich Ciphertext sieht. Geprüft werden Session-Aufbau über die
 * API-Formate, Persistenz im verschlüsselten Key-Store und Gruppen-Sender-Keys.
 */
describe('E2E über API-Formate und Key-Store', () => {
  it('baut eine Session auf und tauscht 30 Nachrichten aus, ohne Klartext am Server', async () => {
    // ── Alice richtet ihr Gerät ein und lädt Prekeys hoch ───────────────
    const aliceIdentity = createIdentity();
    const aliceSignedPrekey = generateSignedPrekey(aliceIdentity, 1);
    const aliceOneTimePrekeys = generateOneTimePrekeys(1, 5);

    const aliceStore = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    await aliceStore.saveIdentity(aliceIdentity);
    await aliceStore.savePrekeys({
      signedPrekey: aliceSignedPrekey,
      oneTimePrekeys: aliceOneTimePrekeys,
    });

    const upload = deviceKeyUploadToApi({
      identity: aliceIdentity,
      signedPrekey: aliceSignedPrekey,
      oneTimePrekeys: aliceOneTimePrekeys,
      registrationId: 7,
    });

    // „Server" speichert nur die öffentlichen Bundle-Daten.
    const serverBundle: PrekeyBundle = {
      userId: '11111111-1111-4111-8111-111111111111',
      deviceId: '22222222-2222-4222-8222-222222222222',
      registrationId: upload.registrationId,
      identityDhPublicKey: upload.identityDhPublicKey,
      identitySigningPublicKey: upload.identitySigningPublicKey,
      signedPrekey: upload.signedPrekey,
      oneTimePrekey: upload.oneTimePrekeys[0] ?? null,
    };

    // ── Bob claimt das Bundle und startet die Session ───────────────────
    const bobIdentity = createIdentity();
    const bobStore = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    await bobStore.saveIdentity(bobIdentity);

    const claimedBundle = prekeyBundleFromApi(serverBundle);
    const outbound = createOutboundSession({ identity: bobIdentity, bundle: claimedBundle });

    // Alice' Safety Number muss mit Bobs übereinstimmen.
    const inbound = createInboundSession({
      identity: aliceIdentity,
      signedPrekey: aliceSignedPrekey,
      oneTimePrekey:
        aliceOneTimePrekeys.find(
          (prekey) => prekey.id === outbound.initialMessage.oneTimePrekeyId,
        ) ?? null,
      initialMessage: outbound.initialMessage,
    });
    expect(outbound.safetyNumber).toBe(inbound.safetyNumber);

    let bobSession = DoubleRatchetSession.fromState(outbound.session.toState());
    let aliceSession = DoubleRatchetSession.fromState(inbound.session.toState());

    const peerAliceKey = `${serverBundle.userId}:${serverBundle.deviceId}`;
    const peerBobKey = '33333333-3333-4333-8333-333333333333:44444444-4444-4444-8444-444444444444';

    // ── 30 Nachrichten abwechselnd, jeweils mit Neustart aus dem Store ──
    const wireCopies: Uint8Array[] = [];
    for (let round = 0; round < 15; round += 1) {
      const request = bobSession.encrypt(utf8Encode(`bob-nachricht-${round}`));
      wireCopies.push(request.ciphertext);
      expect(utf8Decode(aliceSession.decrypt(request.header, request.ciphertext))).toBe(
        `bob-nachricht-${round}`,
      );

      const reply = aliceSession.encrypt(utf8Encode(`alice-antwort-${round}`));
      wireCopies.push(reply.ciphertext);
      expect(utf8Decode(bobSession.decrypt(reply.header, reply.ciphertext))).toBe(
        `alice-antwort-${round}`,
      );

      // Session-Zustand wie nach einem Reload persistieren und neu laden.
      await bobStore.saveSession(peerAliceKey, bobSession.toState());
      await aliceStore.saveSession(peerBobKey, aliceSession.toState());
      bobSession = DoubleRatchetSession.fromState((await bobStore.loadSession(peerAliceKey))!);
      aliceSession = DoubleRatchetSession.fromState(
        (await aliceStore.loadSession(peerBobKey))!,
      );
    }

    // Der „Server" hat niemals Klartext gesehen.
    const decoder = new TextDecoder();
    for (const ciphertext of wireCopies) {
      const asText = decoder.decode(ciphertext);
      expect(asText).not.toContain('bob-nachricht');
      expect(asText).not.toContain('alice-antwort');
    }

    // Und die Sessions sind weiterhin funktionsfähig.
    const finalMessage = bobSession.encrypt(utf8Encode('letzte Nachricht'));
    expect(utf8Decode(aliceSession.decrypt(finalMessage.header, finalMessage.ciphertext))).toBe(
      'letzte Nachricht',
    );
  });

  it('verteilt Gruppen-Sender-Keys über 1:1-Sessions (simuliert)', () => {
    // Jedes Mitglied erzeugt einen Sender Key; die Distribution wird in der
    // Praxis per Double Ratchet an jedes Gerät verschlüsselt übertragen.
    // Jeder Empfänger hält pro (Gruppe, Sender-Gerät, Epoche) einen eigenen State.
    const alice = SenderKeyState.create({ groupId: 'team-nexus', epoch: 1 });
    const bob = SenderKeyState.create({ groupId: 'team-nexus', epoch: 1 });

    const bobSeesAlice = SenderKeyState.fromDistribution(alice.toDistribution());
    const carolSeesAlice = SenderKeyState.fromDistribution(alice.toDistribution());
    const aliceSeesBob = SenderKeyState.fromDistribution(bob.toDistribution());
    const carolSeesBob = SenderKeyState.fromDistribution(bob.toDistribution());

    const first = alice.encrypt(utf8Encode('Hallo von Alice'));
    expect(utf8Decode(bobSeesAlice.decrypt(first))).toBe('Hallo von Alice');
    expect(utf8Decode(carolSeesAlice.decrypt(first))).toBe('Hallo von Alice');

    const second = bob.encrypt(utf8Encode('Hallo von Bob'));
    expect(utf8Decode(aliceSeesBob.decrypt(second))).toBe('Hallo von Bob');
    expect(utf8Decode(carolSeesBob.decrypt(second))).toBe('Hallo von Bob');
  });
});
