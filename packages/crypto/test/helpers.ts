import { expect } from 'vitest';
import {
  CryptoError,
  createIdentity,
  generateOneTimePrekeys,
  generateSignedPrekey,
  toOneTimePrekeyPublic,
  toSignedPrekeyPublic,
  type CryptoErrorCode,
  type IdentityKeyPair,
  type OneTimePrekeyPair,
  type PrekeyBundlePublic,
  type SignedPrekeyPair,
} from '../src';

export interface Party {
  identity: IdentityKeyPair;
  signedPrekey: SignedPrekeyPair;
  oneTimePrekeys: OneTimePrekeyPair[];
}

export function createParty(options: { opkCount?: number; spkId?: number } = {}): Party {
  const identity = createIdentity();
  const signedPrekey = generateSignedPrekey(identity, options.spkId ?? 1);
  const oneTimePrekeys = generateOneTimePrekeys(100, options.opkCount ?? 10);
  return { identity, signedPrekey, oneTimePrekeys };
}

export function bundleFor(party: Party, options: { withOpk?: boolean } = {}): PrekeyBundlePublic {
  const oneTimePrekey =
    options.withOpk === false ? null : party.oneTimePrekeys[0] ?? null;
  return {
    identityDhPublicKey: party.identity.dhPublicKey,
    identitySigningPublicKey: party.identity.signingPublicKey,
    registrationId: 42,
    signedPrekey: toSignedPrekeyPublic(party.signedPrekey),
    oneTimePrekey: oneTimePrekey ? toOneTimePrekeyPublic(oneTimePrekey) : null,
  };
}

export function expectCryptoError(fn: () => unknown, code: CryptoErrorCode): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(CryptoError);
    expect((error as CryptoError).code).toBe(code);
    return;
  }
  throw new Error(`Erwarteter CryptoError "${code}" wurde nicht geworfen.`);
}

export async function expectRejectsWithCode(
  promise: Promise<unknown>,
  code: CryptoErrorCode,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CryptoError);
    expect((error as CryptoError).code).toBe(code);
    return;
  }
  throw new Error(`Erwarteter CryptoError "${code}" wurde nicht geworfen.`);
}

export function expectBytesEqual(actual: Uint8Array, expected: Uint8Array): void {
  expect(Array.from(actual)).toEqual(Array.from(expected));
}
