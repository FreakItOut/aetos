import { assertLength, concatBytes, utf8Encode } from './base64url';
import { fail } from './errors';
import {
  ed25519Sign,
  ed25519Verify,
  generateX25519KeyPair,
  hkdfSha256,
  x25519SharedSecret,
  type X25519KeyPair,
} from './primitives';
import type {
  Bytes,
  IdentityKeyPair,
  OneTimePrekeyPair,
  OneTimePrekeyPublic,
  PrekeyBundlePublic,
  SignedPrekeyPair,
  SignedPrekeyPublic,
  X3DHInitialMessage,
} from './types';

/**
 * X3DH (Extended Triple Diffie-Hellman) — Signal-inspiriert, mit eigenen
 * Domänentrennungs-Strings.
 *
 *   DH1 = DH(IK_A,  SPK_B)
 *   DH2 = DH(EK_A,  IK_B)
 *   DH3 = DH(EK_A,  SPK_B)
 *   DH4 = DH(EK_A,  OPK_B)   (optional, nur wenn eine OPK verbraucht wurde)
 *
 *   SK  = HKDF-SHA256(DH1 ‖ DH2 ‖ DH3 ‖ DH4,
 *                     salt = 32 × 0xFF, info = "NexusX3DH-v1")
 *   AD  = "NexusX3DH-v1" ‖ IK_A(dh) ‖ IK_B(dh)
 *
 * Die Signed-Prekey-Signatur wird vor jedem DH-Austausch geprüft; damit kann
 * ein kompromittierter Server keine eigenen Prekeys unterschieben.
 */
const X3DH_SALT = new Uint8Array(32).fill(0xff);
const X3DH_INFO = utf8Encode('NexusX3DH-v1');

export interface X3DHInitResult {
  sharedSecret: Bytes;
  associatedData: Bytes;
  initialMessage: X3DHInitialMessage;
}

export interface X3DHRespondResult {
  sharedSecret: Bytes;
  associatedData: Bytes;
}

export function x3dhInitiate(options: {
  identity: IdentityKeyPair;
  bundle: PrekeyBundlePublic;
  /** Nur für deterministische Tests; sonst frisch erzeugt. */
  ephemeralKeyPair?: X25519KeyPair;
}): X3DHInitResult {
  const { identity, bundle } = options;
  assertLength(identity.dhPublicKey, 32, 'Identity-DH-Public-Key');
  assertLength(identity.dhSecretKey, 32, 'Identity-DH-Secret-Key');
  assertLength(bundle.identityDhPublicKey, 32, 'Prekey: Identity-DH-Key');
  assertLength(bundle.identitySigningPublicKey, 32, 'Prekey: Identity-Signing-Key');
  assertLength(bundle.signedPrekey.publicKey, 32, 'Prekey: Signed-Prekey');
  assertLength(bundle.signedPrekey.signature, 64, 'Prekey: Signed-Prekey-Signatur');

  if (
    !ed25519Verify(
      bundle.signedPrekey.publicKey,
      bundle.signedPrekey.signature,
      bundle.identitySigningPublicKey,
    )
  ) {
    fail(
      'invalid_signature',
      'Das Prekey-Bundle des Empfängers ist nicht korrekt signiert (möglicher Server-MITM).',
    );
  }

  const ephemeral = options.ephemeralKeyPair ?? generateX25519KeyPair();

  const dh1 = x25519SharedSecretSafe(identity.dhSecretKey, bundle.signedPrekey.publicKey);
  const dh2 = x25519SharedSecretSafe(ephemeral.secretKey, bundle.identityDhPublicKey);
  const dh3 = x25519SharedSecretSafe(ephemeral.secretKey, bundle.signedPrekey.publicKey);

  const parts: Bytes[] = [dh1, dh2, dh3];
  if (bundle.oneTimePrekey) {
    assertLength(bundle.oneTimePrekey.publicKey, 32, 'Prekey: One-Time-Prekey');
    parts.push(x25519SharedSecretSafe(ephemeral.secretKey, bundle.oneTimePrekey.publicKey));
  }

  return {
    sharedSecret: hkdfSha256(concatBytes(...parts), X3DH_SALT, X3DH_INFO, 32),
    associatedData: associatedData(
      identity.dhPublicKey,
      bundle.identityDhPublicKey,
      identity.signingPublicKey,
      bundle.identitySigningPublicKey,
    ),
    initialMessage: {
      identityDhPublicKey: identity.dhPublicKey,
      identitySigningPublicKey: identity.signingPublicKey,
      ephemeralPublicKey: ephemeral.publicKey,
      signedPrekeyId: bundle.signedPrekey.id,
      oneTimePrekeyId: bundle.oneTimePrekey?.id ?? null,
    },
  };
}

export function x3dhRespond(options: {
  identity: IdentityKeyPair;
  signedPrekey: SignedPrekeyPair;
  oneTimePrekey: OneTimePrekeyPair | null;
  initialMessage: X3DHInitialMessage;
}): X3DHRespondResult {
  const { identity, signedPrekey, initialMessage } = options;
  assertLength(initialMessage.identityDhPublicKey, 32, 'Initial: Identity-DH-Key');
  assertLength(initialMessage.identitySigningPublicKey, 32, 'Initial: Identity-Signing-Key');
  assertLength(initialMessage.ephemeralPublicKey, 32, 'Initial: Ephemeral-Key');

  if (initialMessage.signedPrekeyId !== signedPrekey.id) {
    fail('missing_prekey', 'Signed-Prekey-ID ist unbekannt oder wurde bereits rotiert.');
  }

  // Eine OPK wird nur verwendet, wenn der Sender sie im Initial-Message nennt.
  const oneTimePrekey =
    initialMessage.oneTimePrekeyId !== null ? options.oneTimePrekey : null;
  if (initialMessage.oneTimePrekeyId !== null) {
    if (!oneTimePrekey || oneTimePrekey.id !== initialMessage.oneTimePrekeyId) {
      fail('missing_prekey', 'One-Time-Prekey-ID ist unbekannt oder wurde bereits verbraucht.');
    }
    assertLength(oneTimePrekey.publicKey, 32, 'One-Time-Prekey');
  }

  const dh1 = x25519SharedSecretSafe(signedPrekey.secretKey, initialMessage.identityDhPublicKey);
  const dh2 = x25519SharedSecretSafe(identity.dhSecretKey, initialMessage.ephemeralPublicKey);
  const dh3 = x25519SharedSecretSafe(signedPrekey.secretKey, initialMessage.ephemeralPublicKey);

  const parts: Bytes[] = [dh1, dh2, dh3];
  if (oneTimePrekey) {
    parts.push(x25519SharedSecretSafe(oneTimePrekey.secretKey, initialMessage.ephemeralPublicKey));
  }

  return {
    sharedSecret: hkdfSha256(concatBytes(...parts), X3DH_SALT, X3DH_INFO, 32),
    associatedData: associatedData(
      initialMessage.identityDhPublicKey,
      identity.dhPublicKey,
      initialMessage.identitySigningPublicKey,
      identity.signingPublicKey,
    ),
  };
}

// ── Prekey-Erzeugung (Geräteseite) ───────────────────────────────────────

export function generateSignedPrekey(identity: IdentityKeyPair, id: number): SignedPrekeyPair {
  const keyPair = generateX25519KeyPair();
  const signature = ed25519Sign(keyPair.publicKey, identity.signingSecretKey);
  return {
    id,
    publicKey: keyPair.publicKey,
    secretKey: keyPair.secretKey,
    signature,
    createdAt: Date.now(),
  };
}

export function generateOneTimePrekeys(startId: number, count: number): OneTimePrekeyPair[] {
  if (!Number.isInteger(count) || count < 0 || count > 500) {
    fail('invalid_message', 'Ungültige Anzahl an One-Time-Prekeys.');
  }
  const now = Date.now();
  return Array.from({ length: count }, (_, index) => {
    const keyPair = generateX25519KeyPair();
    return {
      id: startId + index,
      publicKey: keyPair.publicKey,
      secretKey: keyPair.secretKey,
      createdAt: now,
    };
  });
}

export function toSignedPrekeyPublic(signedPrekey: SignedPrekeyPair): SignedPrekeyPublic {
  return {
    id: signedPrekey.id,
    publicKey: signedPrekey.publicKey,
    signature: signedPrekey.signature,
  };
}

export function toOneTimePrekeyPublic(oneTimePrekey: OneTimePrekeyPair): OneTimePrekeyPublic {
  return { id: oneTimePrekey.id, publicKey: oneTimePrekey.publicKey };
}

function associatedData(
  initiatorDh: Bytes,
  responderDh: Bytes,
  initiatorSigning: Bytes,
  responderSigning: Bytes,
): Bytes {
  return concatBytes(X3DH_INFO, initiatorDh, responderDh, initiatorSigning, responderSigning);
}

function x25519SharedSecretSafe(secretKey: Bytes, publicKey: Bytes): Bytes {
  assertLength(secretKey, 32, 'DH-Secret-Key');
  assertLength(publicKey, 32, 'DH-Public-Key');
  // Der Low-Order-Check von @noble/curves verhindert kleine Untergruppen.
  return x25519SharedSecret(secretKey, publicKey);
}
