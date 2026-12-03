import { bytesToHex } from './base64url';
import { DoubleRatchetSession } from './double-ratchet';
import { fail } from './errors';
import { computeSafetyNumber, safetyNumberPayload } from './safety-number';
import { generateEd25519KeyPair, generateX25519KeyPair } from './primitives';
import type {
  IdentityKeyPair,
  OneTimePrekeyPair,
  PrekeyBundlePublic,
  SignedPrekeyPair,
  X3DHInitialMessage,
} from './types';
import { x3dhInitiate, x3dhRespond } from './x3dh';

/** Erzeugt eine frische Geräte-Identität (X25519 für DH + Ed25519 für Signaturen). */
export function createIdentity(): IdentityKeyPair {
  const dh = generateX25519KeyPair();
  const signing = generateEd25519KeyPair();
  return {
    dhPublicKey: dh.publicKey,
    dhSecretKey: dh.secretKey,
    signingPublicKey: signing.publicKey,
    signingSecretKey: signing.secretKey,
  };
}

export interface OutboundSession {
  session: DoubleRatchetSession;
  initialMessage: X3DHInitialMessage;
  safetyNumber: string;
  remoteIdentitySigningPublicKey: Uint8Array;
}

/**
 * Baut als Sender eine Session zum Zielgerät auf.
 * Prüft die Signed-Prekey-Signatur (X3DH) und liefert die Initial-Message,
 * die der ersten versendeten Nachricht beigelegt wird.
 */
export function createOutboundSession(options: {
  identity: IdentityKeyPair;
  bundle: PrekeyBundlePublic;
}): OutboundSession {
  const result = x3dhInitiate({
    identity: options.identity,
    bundle: options.bundle,
  });
  const session = DoubleRatchetSession.initializeInitiator({
    sharedSecret: result.sharedSecret,
    associatedData: result.associatedData,
    remoteRatchetPublicKey: options.bundle.signedPrekey.publicKey,
  });
  return {
    session,
    initialMessage: result.initialMessage,
    safetyNumber: computeSafetyNumber(
      options.identity.signingPublicKey,
      options.bundle.identitySigningPublicKey,
    ),
    remoteIdentitySigningPublicKey: options.bundle.identitySigningPublicKey,
  };
}

/** Baut als Empfänger die Session aus der Initial-Message auf (noch ohne Nachricht). */
export function createInboundSession(options: {
  identity: IdentityKeyPair;
  signedPrekey: SignedPrekeyPair;
  oneTimePrekey: OneTimePrekeyPair | null;
  initialMessage: X3DHInitialMessage;
}): { session: DoubleRatchetSession; safetyNumber: string } {
  const result = x3dhRespond(options);
  const session = DoubleRatchetSession.initializeResponder({
    sharedSecret: result.sharedSecret,
    associatedData: result.associatedData,
    signedPrekey: {
      publicKey: options.signedPrekey.publicKey,
      secretKey: options.signedPrekey.secretKey,
    },
  });
  return {
    session,
    safetyNumber: computeSafetyNumber(
      options.identity.signingPublicKey,
      options.initialMessage.identitySigningPublicKey,
    ),
  };
}

/** Peer-ID im Key-Store: Geräteidentität (userId:deviceId). */
export function buildPeerId(userId: string, deviceId: string): string {
  if (!userId || !deviceId || userId.includes('/') || deviceId.includes('/')) {
    fail('invalid_message', 'Ungültige Peer-ID.');
  }
  return `${userId}:${deviceId}`;
}

export function identityFingerprint(identity: IdentityKeyPair): string {
  return bytesToHex(identity.signingPublicKey.slice(0, 8));
}

export { safetyNumberPayload };
