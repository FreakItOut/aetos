import { utf8Decode, utf8Encode } from '../base64url';
import { CryptoError, fail } from '../errors';
import { argon2idDeriveAsync, randomBytes, type Argon2idParams } from '../primitives';
import { MIN_PASSPHRASE_LENGTH } from './master-key';

/**
 * Verschlüsseltes Key-Backup für den Geräte-Umzug.
 *
 * Aufbau (JSON-Text, rein lokal — kein Netzwerk, keine Dateisystem-API):
 *   { header: KeyBackupHeader, data: base64(AES-256-GCM-Ciphertext) }
 *
 * Schlüssel = Argon2id(passphrase, salt, params); die Kopfdaten (Format,
 * Version, KDF-Parameter, Salt, IV) sind über die AAD `KEY_BACKUP_AAD`
 * authentifiziert. Falsche Passphrase oder manipulierte Daten schlagen bei
 * der GCM-Authentifizierung fehl.
 */

export const KEY_BACKUP_FORMAT = 'nexus-keybackup';
/**
 * v2: AAD authentifiziert den vollständigen Header. v1-Zwischenstände aus der
 * Entwicklung (nur Format/Version in der AAD) sind bewusst **nicht** kompatibel.
 */
export const KEY_BACKUP_VERSION = 2;
/** Format-/Versions-Tag (die eigentliche AAD ist der kanonische Header). */
export const KEY_BACKUP_AAD = 'nexus-keybackup:v2';

/** Harte Obergrenze für die JSON-Nutzlast (UTF-8). */
export const MAX_KEY_BACKUP_BYTES = 64 * 1024 * 1024;
const KEY_BACKUP_SALT_LENGTH = 16;
const KEY_BACKUP_IV_LENGTH = 12;
const KEY_BACKUP_KEY_LENGTH = 32;

export interface KeyBackupHeader {
  format: typeof KEY_BACKUP_FORMAT;
  version: typeof KEY_BACKUP_VERSION;
  createdAt: number;
  kdf: { name: 'argon2id'; t: number; m: number; p: number; salt: string /* base64 */ };
  cipher: 'aes-256-gcm';
  iv: string; // base64, 12 B
}

interface KeyBackupEnvelope {
  header: KeyBackupHeader;
  data: string;
}

export async function sealKeyBackup(input: {
  entries: Record<string, unknown>;
  passphrase: string;
  createdAt?: number;
  params?: Argon2idParams;
}): Promise<string> {
  const entries = assertEntries(input.entries);
  if (typeof input.passphrase !== 'string' || input.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    fail('invalid_key', `Passphrase muss mindestens ${MIN_PASSPHRASE_LENGTH} Zeichen haben.`);
  }

  const createdAt = input.createdAt ?? Date.now();
  if (!Number.isSafeInteger(createdAt) || createdAt < 0) {
    fail('invalid_message', 'Ungültiger createdAt-Zeitpunkt.');
  }
  const params = assertParams(input.params ?? { t: 3, m: 65_536, p: 1 });

  const plaintext = utf8Encode(JSON.stringify(entries));
  if (plaintext.length > MAX_KEY_BACKUP_BYTES) {
    fail('invalid_message', 'Key-Backup ist zu groß (max. 64 MiB).');
  }

  const salt = randomBytes(KEY_BACKUP_SALT_LENGTH);
  const iv = randomBytes(KEY_BACKUP_IV_LENGTH);
  const header: KeyBackupHeader = {
    format: KEY_BACKUP_FORMAT,
    version: KEY_BACKUP_VERSION,
    createdAt,
    kdf: { name: 'argon2id', t: params.t, m: params.m, p: params.p, salt: toBase64(salt) },
    cipher: 'aes-256-gcm',
    iv: toBase64(iv),
  };
  const key = await deriveBackupKey(input.passphrase, salt, params);
  const ciphertext = await encryptBackup(plaintext, key, iv, buildAad(header));

  const envelope: KeyBackupEnvelope = { header, data: toBase64(ciphertext) };
  return JSON.stringify(envelope);
}

export async function openKeyBackup(
  text: string,
  passphrase: string,
): Promise<{ entries: Record<string, unknown>; createdAt: number }> {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    fail('invalid_key', `Passphrase muss mindestens ${MIN_PASSPHRASE_LENGTH} Zeichen haben.`);
  }

  const envelope = parseEnvelope(text);
  const { header } = envelope;
  const params = assertParams(header.kdf);
  const salt = fromBase64(header.kdf.salt, KEY_BACKUP_SALT_LENGTH, 'Salt');
  const iv = fromBase64(header.iv, KEY_BACKUP_IV_LENGTH, 'IV');

  const key = await deriveBackupKey(passphrase, salt, params);
  const plaintext = await decryptBackup(decodeData(envelope.data), key, iv, buildAad(header));
  if (plaintext.length > MAX_KEY_BACKUP_BYTES) {
    fail('invalid_message', 'Key-Backup ist zu groß (max. 64 MiB).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(plaintext));
  } catch {
    fail('state_error', 'Key-Backup-Inhalt ist kein gültiges JSON.');
  }
  return { entries: assertEntries(parsed), createdAt: header.createdAt };
}

function parseEnvelope(text: string): KeyBackupEnvelope {
  if (typeof text !== 'string' || text.length === 0) {
    fail('state_error', 'Key-Backup ist leer.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('state_error', 'Key-Backup ist kein gültiges JSON.');
  }
  if (!isRecord(raw)) {
    fail('state_error', 'Key-Backup hat ein ungültiges Format.');
  }

  const header = raw.header;
  if (!isRecord(header)) {
    fail('state_error', 'Key-Backup-Header fehlt.');
  }
  if (header.format !== KEY_BACKUP_FORMAT) {
    fail('state_error', 'Unbekanntes Key-Backup-Format.');
  }
  if (header.version !== KEY_BACKUP_VERSION) {
    fail('state_error', 'Unbekannte Key-Backup-Version.');
  }
  if (header.cipher !== 'aes-256-gcm') {
    fail('state_error', 'Unbekanntes Key-Backup-Cipher.');
  }
  if (!Number.isSafeInteger(header.createdAt) || (header.createdAt as number) < 0) {
    fail('state_error', 'Ungültiger createdAt-Zeitpunkt.');
  }

  const kdf = header.kdf;
  if (!isRecord(kdf) || kdf.name !== 'argon2id') {
    fail('state_error', 'Unbekanntes Key-Backup-KDF.');
  }
  if (
    typeof kdf.salt !== 'string' ||
    typeof header.iv !== 'string' ||
    typeof raw.data !== 'string'
  ) {
    fail('state_error', 'Key-Backup-Header ist unvollständig.');
  }

  // IV/Salt werden hier nur strukturell geprüft; inhaltlich streng in openKeyBackup.
  return {
    header: header as unknown as KeyBackupHeader,
    data: raw.data as string,
  };
}

function assertParams(params: {
  t: number;
  m: number;
  p: number;
  name?: 'argon2id';
}): Argon2idParams {
  const { t, m, p } = params;
  // Harte Caps: ein manipulierter Header darf keinen lokalen Freeze auslösen.
  if (
    !Number.isSafeInteger(t) ||
    t < 1 ||
    t > 10 ||
    !Number.isSafeInteger(m) ||
    m < 8_192 ||
    m > 262_144 ||
    !Number.isSafeInteger(p) ||
    p < 1 ||
    p > 4
  ) {
    fail('state_error', 'Ungültige Argon2id-Parameter im Key-Backup.');
  }
  return { t, m, p };
}

function assertEntries(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    fail('invalid_message', 'Key-Backup-Einträge müssen ein Objekt sein.');
  }

  const entries = value as Record<string, unknown>;
  for (const [key, entry] of Object.entries(entries)) {
    if (key.length === 0 || key.length > 512) {
      fail('invalid_message', 'Ungültiger Key-Backup-Eintragsschlüssel.');
    }
    try {
      if (entry === undefined || JSON.stringify(entry) === undefined) {
        fail('invalid_message', `Key-Backup-Eintrag "${key}" ist nicht serialisierbar.`);
      }
    } catch (error) {
      if (error instanceof CryptoError) throw error;
      fail('invalid_message', `Key-Backup-Eintrag "${key}" ist nicht serialisierbar.`);
    }
  }
  return entries;
}

async function deriveBackupKey(
  passphrase: string,
  salt: Uint8Array,
  params: Argon2idParams,
): Promise<Uint8Array> {
  return argon2idDeriveAsync(utf8Encode(passphrase), salt, params, KEY_BACKUP_KEY_LENGTH);
}

/**
 * AAD = vollständiger kanonischer Header (UTF-8). Damit sind Format, Version,
 * createdAt, KDF-Parameter, Salt, Cipher und IV authentifiziert — eine
 * Manipulation am Header schlägt bei GCM fehl (`authentication_failed`).
 * `KEY_BACKUP_AAD` bleibt der Format-/Versions-Tag für Doku/Kompatibilität.
 */
function buildAad(header: KeyBackupHeader): Uint8Array {
  return utf8Encode(
    `${header.format}:${header.version}:${header.createdAt}:${header.kdf.name}:${header.kdf.t}:${header.kdf.m}:${header.kdf.p}:${header.kdf.salt}:${header.cipher}:${header.iv}`,
  );
}

async function encryptBackup(
  plaintext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(key),
    { name: 'AES-GCM' },
    false,
    ['encrypt'],
  );
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(additionalData),
    },
    cryptoKey,
    toArrayBuffer(plaintext),
  );
  return new Uint8Array(ciphertext);
}

async function decryptBackup(
  ciphertext: Uint8Array,
  key: Uint8Array,
  iv: Uint8Array,
  additionalData: Uint8Array,
): Promise<Uint8Array> {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    toArrayBuffer(key),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  try {
    const plaintext = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(iv),
        additionalData: toArrayBuffer(additionalData),
      },
      cryptoKey,
      toArrayBuffer(ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch {
    throw new CryptoError(
      'authentication_failed',
      'Key-Backup konnte nicht entschlüsselt werden (falsche Passphrase oder Manipulation).',
    );
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Ciphertext-Daten: jede Base64-/Längenabweichung ist Manipulation. */
function decodeData(value: string): Uint8Array {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new CryptoError('authentication_failed', 'Ungültige Key-Backup-Daten.');
  }
  try {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    throw new CryptoError('authentication_failed', 'Ungültige Key-Backup-Daten.');
  }
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(value: string, expectedLength?: number, name = 'Wert'): Uint8Array {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    fail('state_error', `Ungültiger base64-${name} im Key-Backup.`);
  }
  let out: Uint8Array;
  try {
    const binary = atob(value);
    out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  } catch {
    fail('state_error', `Ungültiger base64-${name} im Key-Backup.`);
  }
  if (expectedLength !== undefined && out.length !== expectedLength) {
    fail('state_error', `${name} im Key-Backup hat eine falsche Länge.`);
  }
  return out;
}
