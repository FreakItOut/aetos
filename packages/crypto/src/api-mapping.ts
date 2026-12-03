import { base64UrlToBytes, bytesToBase64Url } from './base64url';
import type { DeviceKeyUpload, PrekeyBundle as ApiPrekeyBundle } from '@nexus/protocol';
import { fail } from './errors';
import type {
  IdentityKeyPair,
  OneTimePrekeyPair,
  PrekeyBundlePublic,
  SignedPrekeyPair,
} from './types';

/** Mapping zwischen API-Verträgen (base64url) und dem Krypto-Kern (Bytes). */

export function prekeyBundleFromApi(bundle: ApiPrekeyBundle): PrekeyBundlePublic {
  const identityDhPublicKey = decodeKey(bundle.identityDhPublicKey, 'identityDhPublicKey');
  const identitySigningPublicKey = decodeKey(
    bundle.identitySigningPublicKey,
    'identitySigningPublicKey',
  );
  const signedPrekey = {
    id: bundle.signedPrekey.id,
    publicKey: decodeKey(bundle.signedPrekey.publicKey, 'signedPrekey.publicKey'),
    signature: decodeSignature(bundle.signedPrekey.signature),
  };
  const oneTimePrekey = bundle.oneTimePrekey
    ? {
        id: bundle.oneTimePrekey.id,
        publicKey: decodeKey(bundle.oneTimePrekey.publicKey, 'oneTimePrekey.publicKey'),
      }
    : null;
  return {
    identityDhPublicKey,
    identitySigningPublicKey,
    registrationId: bundle.registrationId,
    signedPrekey,
    oneTimePrekey,
  };
}

export function deviceKeyUploadToApi(input: {
  identity: IdentityKeyPair;
  signedPrekey: SignedPrekeyPair;
  oneTimePrekeys: OneTimePrekeyPair[];
  registrationId: number;
}): DeviceKeyUpload {
  return {
    identityDhPublicKey: bytesToBase64Url(input.identity.dhPublicKey),
    identitySigningPublicKey: bytesToBase64Url(input.identity.signingPublicKey),
    registrationId: input.registrationId,
    signedPrekey: {
      id: input.signedPrekey.id,
      publicKey: bytesToBase64Url(input.signedPrekey.publicKey),
      signature: bytesToBase64Url(input.signedPrekey.signature),
    },
    oneTimePrekeys: input.oneTimePrekeys.map((prekey) => ({
      id: prekey.id,
      publicKey: bytesToBase64Url(prekey.publicKey),
    })),
  };
}

function decodeKey(value: string, field: string): Uint8Array {
  const bytes = base64UrlToBytes(value);
  if (bytes.length !== 32) fail('invalid_key', `${field} muss 32 Byte haben.`);
  return bytes;
}

function decodeSignature(value: string): Uint8Array {
  const bytes = base64UrlToBytes(value);
  if (bytes.length !== 64) fail('invalid_key', 'Signatur muss 64 Byte haben.');
  return bytes;
}
