import { describe, expect, it } from 'vitest';
import {
  computeSafetyNumber,
  createIdentity,
  isSameSafetyNumber,
  safetyNumberPayload,
} from '../src';

describe('Safety Numbers', () => {
  it('liefert 60 Ziffern in 12 Gruppen à 5', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const number = computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey);
    expect(number).toMatch(/^(\d{5} ){11}\d{5}$/);
    expect(number.replace(/ /g, '')).toHaveLength(60);
  });

  it('ist symmetrisch (Reihenfolge der Keys egal)', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    expect(computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey)).toBe(
      computeSafetyNumber(bob.signingPublicKey, alice.signingPublicKey),
    );
  });

  it('ist deterministisch und key-abhängig', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const carol = createIdentity();
    const ab = computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey);
    expect(computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey)).toBe(ab);
    expect(computeSafetyNumber(alice.signingPublicKey, carol.signingPublicKey)).not.toBe(ab);
  });

  it('vergleicht tolerant gegenüber Leerzeichen', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const number = computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey);
    expect(isSameSafetyNumber(number, number.replace(/ /g, ''))).toBe(true);
    expect(isSameSafetyNumber(number, '00000 00000 00000 00000 00000 00000 00000 00000 00000 00000 00000 00000')).toBe(false);
  });

  it('QR-Payload enthält beide Keys und die Nummer', () => {
    const alice = createIdentity();
    const bob = createIdentity();
    const payload = safetyNumberPayload(alice.signingPublicKey, bob.signingPublicKey);
    expect(payload.startsWith('nexus-safety:1:')).toBe(true);
    expect(payload).toContain(computeSafetyNumber(alice.signingPublicKey, bob.signingPublicKey).replace(/ /g, ''));
    // Beide Reihenfolgen ergeben dieselbe Payload.
    expect(safetyNumberPayload(bob.signingPublicKey, alice.signingPublicKey)).toBe(payload);
  });

  it('verweigert falsche Schlüssellängen', () => {
    expect(() => computeSafetyNumber(new Uint8Array(31), new Uint8Array(32))).toThrow();
  });
});
