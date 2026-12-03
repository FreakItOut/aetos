import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  DoubleRatchetSession,
  EncryptedStore,
  IndexedDbStore,
  MemoryStore,
  NexusKeyStore,
  SenderKeyState,
  createIdentity,
  deriveMasterKeyFromPassphrase,
  generateMasterKey,
  generateMasterKeySalt,
  generateOneTimePrekeys,
  generateSignedPrekey,
  masterKeyFromRaw,
  utf8Decode,
  utf8Encode,
} from '../src';
import { expectRejectsWithCode } from './helpers';

const FAST_ARGON = { t: 1, m: 1_024, p: 1 };

describe('Master-Key', () => {
  it('leitet aus Passphrase + Salt deterministisch 32 Byte ab', async () => {
    const salt = generateMasterKeySalt();
    const a = await deriveMasterKeyFromPassphrase('eine-lange-passphrase', salt, FAST_ARGON);
    const b = await deriveMasterKeyFromPassphrase('eine-lange-passphrase', salt, FAST_ARGON);
    expect(a.length).toBe(32);
    expect(Array.from(a)).toEqual(Array.from(b));
  });

  it('lehnt zu kurze Passphrasen und falsche Salt-/Key-Längen ab', async () => {
    await expectRejectsWithCode(
      deriveMasterKeyFromPassphrase('kurz', generateMasterKeySalt(), FAST_ARGON),
      'invalid_key',
    );
    await expectRejectsWithCode(
      deriveMasterKeyFromPassphrase('lange-passphrase', new Uint8Array(8), FAST_ARGON),
      'invalid_key',
    );
    expect(() => masterKeyFromRaw(new Uint8Array(16))).toThrow();
    expect(masterKeyFromRaw(generateMasterKey()).length).toBe(32);
  });
});

describe('EncryptedStore (at rest)', () => {
  it('ver- und entschlüsselt und verbirgt den Klartext im Rohspeicher', async () => {
    const raw = new MemoryStore();
    const key = generateMasterKey();
    const store = await EncryptedStore.create(raw, key);

    await store.set('identity/main', utf8Encode('hochgeheimer-klartext'));
    const restored = await store.get('identity/main');
    expect(utf8Decode(restored!)).toBe('hochgeheimer-klartext');

    const rawBytes = await raw.get('identity/main');
    expect(rawBytes).not.toBeNull();
    expect(new TextDecoder().decode(rawBytes!)).not.toContain('hochgeheimer-klartext');
    expect(rawBytes![0]).toBe(1); // Version
  });

  it('verweigert einen falschen Master-Key', async () => {
    const raw = new MemoryStore();
    const store = await EncryptedStore.create(raw, generateMasterKey());
    await store.set('a', utf8Encode('wert'));

    const other = await EncryptedStore.create(raw, generateMasterKey());
    await expectRejectsWithCode(other.get('a'), 'authentication_failed');
  });

  it('bindet Werte an ihren Schlüsselnamen (AAD)', async () => {
    const raw = new MemoryStore();
    const store = await EncryptedStore.create(raw, generateMasterKey());
    await store.set('session/a', utf8Encode('vertraulich'));

    const blob = await raw.get('session/a');
    expect(blob).not.toBeNull();
    await raw.set('session/b', blob!);

    await expectRejectsWithCode(store.get('session/b'), 'authentication_failed');
  });
});

describe('NexusKeyStore', () => {
  it('speichert Identität, Prekeys, Sessions, Sender Keys und Meta', async () => {
    const backend = new MemoryStore();
    const store = await NexusKeyStore.create({ backend, masterKey: generateMasterKey() });

    const identity = createIdentity();
    await store.saveIdentity(identity);
    const loadedIdentity = await store.loadIdentity();
    expect(Array.from(loadedIdentity!.signingPublicKey)).toEqual(
      Array.from(identity.signingPublicKey),
    );

    const signedPrekey = generateSignedPrekey(identity, 1);
    const oneTimePrekeys = generateOneTimePrekeys(10, 5);
    await store.savePrekeys({ signedPrekey, oneTimePrekeys });
    const loadedPrekeys = await store.loadPrekeys();
    expect(loadedPrekeys?.oneTimePrekeys).toHaveLength(5);
    expect(loadedPrekeys?.signedPrekey.signature.length).toBe(64);

    // Double-Ratchet-State persistieren und wieder laden
    const sessionState = DoubleRatchetSession.fromState(
      DoubleRatchetSession.initializeInitiator({
        sharedSecret: new Uint8Array(32).fill(7),
        associatedData: utf8Encode('ad'),
        remoteRatchetPublicKey: new Uint8Array(32).fill(9),
      }).toState(),
    ).toState();
    await store.saveSession('user-1:device-1', sessionState);
    const loadedSession = await store.loadSession('user-1:device-1');
    expect(loadedSession?.rootKey).toBe(sessionState.rootKey);
    expect(await store.listSessionPeerIds()).toEqual(['user-1:device-1']);

    // Sender Keys
    const senderKey = SenderKeyState.create({ groupId: 'group-1', epoch: 3 });
    await store.saveSenderKey('group-1', 3, senderKey.toState());
    const loadedSenderKey = await store.loadSenderKey('group-1', 3);
    expect(loadedSenderKey?.epoch).toBe(3);
    expect(await store.listSenderKeyEpochs('group-1')).toEqual([3]);

    // Meta
    await store.writeMeta('registrationId', 1234);
    expect(await store.readMeta<number>('registrationId')).toBe(1234);

    // Löschen
    await store.deleteSession('user-1:device-1');
    expect(await store.loadSession('user-1:device-1')).toBeNull();
  });

  it('liefert null für unbekannte Einträge', async () => {
    const store = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    expect(await store.loadIdentity()).toBeNull();
    expect(await store.loadPrekeys()).toBeNull();
    expect(await store.loadSession('nichts')).toBeNull();
  });
});

describe('IndexedDB-Backend', () => {
  it('speichert, listet, löscht und leert Einträge', async () => {
    const store = await IndexedDbStore.open({ dbName: `test-${Date.now()}` });
    await store.set('a', utf8Encode('eins'));
    await store.set('b', utf8Encode('zwei'));
    await store.set('prefix/c', utf8Encode('drei'));

    expect(utf8Decode((await store.get('a'))!)).toBe('eins');
    expect(await store.get('fehlt')).toBeNull();
    expect(await store.keys()).toEqual(['a', 'b', 'prefix/c']);
    expect(await store.keys('prefix/')).toEqual(['prefix/c']);

    await store.delete('a');
    expect(await store.get('a')).toBeNull();

    await store.clear();
    expect(await store.keys()).toEqual([]);
    store.close();
  });

  it('arbeitet vollständig über IndexedDB mit Verschlüsselung', async () => {
    const dbName = `nexus-e2e-test-${Date.now()}`;
    const masterKey = generateMasterKey();
    const backend = await IndexedDbStore.open({ dbName });
    const store = await NexusKeyStore.create({ backend, masterKey });
    const identity = createIdentity();
    await store.saveIdentity(identity);

    // Neu öffnen mit demselben Master-Key → Daten sind lesbar.
    const backend2 = await IndexedDbStore.open({ dbName });
    const store2 = await NexusKeyStore.create({ backend: backend2, masterKey });
    const loaded = await store2.loadIdentity();
    expect(Array.from(loaded!.signingPublicKey)).toEqual(
      Array.from(identity.signingPublicKey),
    );

    // Falscher Master-Key → Lesen schlägt authentifiziert fehl.
    const store3 = await NexusKeyStore.create({
      backend: backend2,
      masterKey: generateMasterKey(),
    });
    await expectRejectsWithCode(store3.loadIdentity(), 'authentication_failed');

    backend.close();
    backend2.close();
  });
});
