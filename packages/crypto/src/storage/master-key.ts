import { assertLength, utf8Encode } from '../base64url';
import { fail } from '../errors';
import {
  argon2idDeriveAsync,
  randomBytes,
  type Argon2idParams,
} from '../primitives';
import type { Bytes } from '../types';

/**
 * Master-Key für den lokalen Key-Store.
 *
 * Quellen:
 *  1. Passphrase → Argon2id (64 MiB, t=3)  → 32-Byte-Master-Key
 *  2. OS-Keychain / WebAuthn-PRF (Desktop bzw. Web) liefert 32 rohe Bytes
 *
 * Der Master-Key wird nie an den Server übertragen und nicht im Store abgelegt.
 */
export const MASTER_KEY_LENGTH = 32;
export const MASTER_KEY_SALT_LENGTH = 16;
export const MIN_PASSPHRASE_LENGTH = 12;
export const DEFAULT_MASTER_KEY_PARAMS: Argon2idParams = { t: 3, m: 65_536, p: 1 };

export function generateMasterKey(): Bytes {
  return randomBytes(MASTER_KEY_LENGTH);
}

export function generateMasterKeySalt(): Bytes {
  return randomBytes(MASTER_KEY_SALT_LENGTH);
}

export async function deriveMasterKeyFromPassphrase(
  passphrase: string,
  salt: Bytes,
  params: Argon2idParams = DEFAULT_MASTER_KEY_PARAMS,
): Promise<Bytes> {
  if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
    fail(
      'invalid_key',
      `Passphrase muss mindestens ${MIN_PASSPHRASE_LENGTH} Zeichen haben.`,
    );
  }
  if (salt.length !== MASTER_KEY_SALT_LENGTH) {
    fail('invalid_key', `Master-Key-Salt muss ${MASTER_KEY_SALT_LENGTH} Byte lang sein.`);
  }
  return argon2idDeriveAsync(utf8Encode(passphrase), salt, params, MASTER_KEY_LENGTH);
}

/** Für OS-Keychain (Tauri) oder WebAuthn-PRF: bereits 32 zufällige Bytes. */
export function masterKeyFromRaw(raw: Bytes): Bytes {
  assertLength(raw, MASTER_KEY_LENGTH, 'Master-Key');
  const copy = new Uint8Array(MASTER_KEY_LENGTH);
  copy.set(raw);
  return copy;
}
