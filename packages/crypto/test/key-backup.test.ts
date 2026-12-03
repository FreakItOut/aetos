import { describe, expect, it } from 'vitest';
import {
  KEY_BACKUP_AAD,
  KEY_BACKUP_FORMAT,
  KEY_BACKUP_VERSION,
  MAX_KEY_BACKUP_BYTES,
  NexusKeyStore,
  MemoryStore,
  generateMasterKey,
  openKeyBackup,
  sealKeyBackup,
} from '../src';
import { expectRejectsWithCode } from './helpers';

const FAST_ARGON = { t: 1, m: 8_192, p: 1 } as const;
const PASSPHRASE = 'eine-sehr-lange-passphrase';

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

interface BackupEnvelope {
  header: {
    format: string;
    version: number;
    createdAt: number;
    kdf: { name: string; t: number; m: number; p: number; salt: string };
    cipher: string;
    iv: string;
  };
  data: string;
}

function parseEnvelope(text: string): BackupEnvelope {
  return JSON.parse(text) as BackupEnvelope;
}

function tamperData(envelope: BackupEnvelope): string {
  const first = envelope.data[0]!;
  const replacement = first === 'A' ? 'B' : 'A';
  const data = replacement + envelope.data.slice(1);
  return JSON.stringify({ ...envelope, data });
}

describe('Key-Backup', () => {
  it('roundtrippt leere und gefüllte Einträge inkl. Unicode', async () => {
    const empty = await sealKeyBackup({
      entries: {},
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });
    await expect(openKeyBackup(empty, PASSPHRASE)).resolves.toMatchObject({ entries: {} });

    const entries = {
      'plaintext/abc': { body: 'Grüße aus Köln 👋', nested: { ok: true } },
      'session/peer-1': { rootKey: 'AAAA', counter: 7 },
      'senderkey/group-1/2': { chainKey: 'BBBB' },
    };
    const text = await sealKeyBackup({
      entries,
      passphrase: PASSPHRASE,
      createdAt: 1_760_000_000_000,
      params: FAST_ARGON,
    });
    const opened = await openKeyBackup(text, PASSPHRASE);
    expect(opened.entries).toEqual(entries);
    expect(opened.createdAt).toBe(1_760_000_000_000);
  });

  it('schreibt Format, KDF-Parameter, Salt und IV in den Header', async () => {
    const text = await sealKeyBackup({
      entries: { 'plaintext/x': { a: 1 } },
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });
    const { header } = parseEnvelope(text);

    expect(header.format).toBe(KEY_BACKUP_FORMAT);
    expect(header.version).toBe(2);
    expect(header.version).toBe(KEY_BACKUP_VERSION);
    expect(header.cipher).toBe('aes-256-gcm');
    expect(header.kdf).toMatchObject({ name: 'argon2id', t: 1, m: 8_192, p: 1 });
    expect(decodeBase64(header.kdf.salt)).toHaveLength(16);
    expect(decodeBase64(header.iv)).toHaveLength(12);
    expect(Number.isSafeInteger(header.createdAt)).toBe(true);
    // AAD ist Format/Version-gebunden.
    expect(KEY_BACKUP_AAD).toBe('nexus-keybackup:v2');
  });

  it('lehnt zu kurze Passphrasen ab', async () => {
    await expectRejectsWithCode(
      sealKeyBackup({ entries: {}, passphrase: 'zu-kurz', params: FAST_ARGON }),
      'invalid_key',
    );
    const text = await sealKeyBackup({
      entries: {},
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });
    await expectRejectsWithCode(openKeyBackup(text, 'kurz'), 'invalid_key');
  });

  it('meldet falsche Passphrase und manipulierte Daten als authentication_failed', async () => {
    const text = await sealKeyBackup({
      entries: { 'plaintext/x': { body: 'geheim' } },
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });
    await expectRejectsWithCode(
      openKeyBackup(text, 'eine-andere-lange-passphrase'),
      'authentication_failed',
    );
    await expectRejectsWithCode(
      openKeyBackup(tamperData(parseEnvelope(text)), PASSPHRASE),
      'authentication_failed',
    );

    const invalidBase64 = parseEnvelope(text);
    invalidBase64.data = '!!!';
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(invalidBase64), PASSPHRASE),
      'authentication_failed',
    );
  });

  it('lehnt kaputtes JSON, falsches Format und falsche Version als state_error ab', async () => {
    await expectRejectsWithCode(openKeyBackup('{', PASSPHRASE), 'state_error');
    await expectRejectsWithCode(openKeyBackup('null', PASSPHRASE), 'state_error');
    await expectRejectsWithCode(openKeyBackup('[]', PASSPHRASE), 'state_error');

    const text = await sealKeyBackup({
      entries: {},
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });

    // v1-Zwischenstände (nur Format/Version in der AAD) sind nicht kompatibel.
    const v1 = parseEnvelope(text);
    v1.header.version = 1;
    await expectRejectsWithCode(openKeyBackup(JSON.stringify(v1), PASSPHRASE), 'state_error');

    const wrongVersion = parseEnvelope(text);
    wrongVersion.header.version = 99;
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(wrongVersion), PASSPHRASE),
      'state_error',
    );

    const wrongFormat = parseEnvelope(text);
    wrongFormat.header.format = 'anderes-format';
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(wrongFormat), PASSPHRASE),
      'state_error',
    );

    const wrongCipher = parseEnvelope(text);
    wrongCipher.header.cipher = 'aes-256-cbc';
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(wrongCipher), PASSPHRASE),
      'state_error',
    );

    const wrongKdf = parseEnvelope(text);
    wrongKdf.header.kdf.name = 'pbkdf2';
    await expectRejectsWithCode(openKeyBackup(JSON.stringify(wrongKdf), PASSPHRASE), 'state_error');
  });

  it('authentifiziert den vollständigen Header (createdAt-Manipulation)', async () => {
    const text = await sealKeyBackup({
      entries: { 'plaintext/x': { body: 'geheim' } },
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });
    const envelope = parseEnvelope(text);
    envelope.header.createdAt += 1;
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(envelope), PASSPHRASE),
      'authentication_failed',
    );
  });

  it('begrenzt KDF-Parameter beim Öffnen (DoS-Schutz)', async () => {
    const text = await sealKeyBackup({
      entries: { 'plaintext/x': { body: 'geheim' } },
      passphrase: PASSPHRASE,
      params: FAST_ARGON,
    });

    const bigMemory = parseEnvelope(text);
    bigMemory.header.kdf.m = 1_048_576;
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(bigMemory), PASSPHRASE),
      'state_error',
    );

    const manyIterations = parseEnvelope(text);
    manyIterations.header.kdf.t = 64;
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(manyIterations), PASSPHRASE),
      'state_error',
    );

    const tooParallel = parseEnvelope(text);
    tooParallel.header.kdf.p = 5;
    await expectRejectsWithCode(
      openKeyBackup(JSON.stringify(tooParallel), PASSPHRASE),
      'state_error',
    );
  });

  it('weist Einträge über 64 MiB als invalid_message ab', async () => {
    const tooLarge = { 'plaintext/riesig': 'x'.repeat(MAX_KEY_BACKUP_BYTES + 1) };
    await expectRejectsWithCode(
      sealKeyBackup({ entries: tooLarge, passphrase: PASSPHRASE, params: FAST_ARGON }),
      'invalid_message',
    );
  });
});

describe('NexusKeyStore Backup-Export/-Import', () => {
  it('exportiert nur die angefragten Präfixe und importiert Lücken füllend', async () => {
    const store = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    await store.writeEntry('session/peer-1', { rootKey: 'A', counter: 1 });
    await store.writeEntry('plaintext/m1', { payload: { type: 'text' } });
    await store.writeEntry('senderkey/g/1', { chainKey: 'B' });
    await store.writeEntry('meta/other', { secret: true });
    await store.writeEntry('identity/main', { dh: 'C' });

    const exported = await store.exportEntries(['session/', 'plaintext/']);
    expect(Object.keys(exported).sort()).toEqual(['plaintext/m1', 'session/peer-1']);

    const target = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    // Vorhandener Eintrag bleibt bei overwrite:false erhalten.
    await target.writeEntry('session/peer-1', { rootKey: 'ALT', counter: 99 });

    const first = await target.importEntries(exported);
    expect(first).toEqual({ imported: 1, skipped: 1 });
    expect(await target.readEntry('session/peer-1')).toEqual({ rootKey: 'ALT', counter: 99 });
    expect(await target.readEntry('plaintext/m1')).toEqual({ payload: { type: 'text' } });

    const second = await target.importEntries(exported);
    expect(second).toEqual({ imported: 0, skipped: 2 });

    const overwritten = await target.importEntries(exported, { overwrite: true });
    expect(overwritten).toEqual({ imported: 2, skipped: 0 });
    expect(await target.readEntry('session/peer-1')).toEqual({ rootKey: 'A', counter: 1 });
  });

  it('begrenzt Importe auf 20.000 Einträge', async () => {
    const store = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    const entries: Record<string, unknown> = {};
    for (let index = 0; index <= 20_000; index += 1) {
      entries[`plaintext/${index}`] = { index };
    }
    await expectRejectsWithCode(store.importEntries(entries), 'invalid_message');
  });

  it('lehnt nicht serialisierbare Einträge ab', async () => {
    const store = await NexusKeyStore.create({
      backend: new MemoryStore(),
      masterKey: generateMasterKey(),
    });
    await expectRejectsWithCode(store.importEntries({ 'session/x': undefined }), 'invalid_message');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    await expectRejectsWithCode(store.importEntries({ 'session/x': circular }), 'invalid_message');
  });
});
