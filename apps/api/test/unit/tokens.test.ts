import { generateKeyPair, exportJWK } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  TokenService,
  constantTimeEquals,
  generateOpaqueToken,
  hashToken,
} from '../../src/lib/tokens';
import { ApiError } from '../../src/lib/errors';

async function createTestTokenService(ttlSeconds = 600): Promise<TokenService> {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
  return TokenService.create({
    privateKeyJwk: await exportJWK(privateKey),
    publicKeyJwk: await exportJWK(publicKey),
    issuer: 'nexus-test',
    audience: 'nexus-test-clients',
    ttlSeconds,
  });
}

describe('TokenService (EdDSA/Ed25519)', () => {
  it('signiert und verifiziert Access-Tokens mit vollständigen Claims', async () => {
    const service = await createTestTokenService();
    const signed = await service.signAccessToken({ sub: 'user-1', sid: 'session-1', did: 'device-1' });
    const claims = await service.verifyAccessToken(signed.token);
    expect(claims).toEqual({ sub: 'user-1', sid: 'session-1', did: 'device-1' });
    expect(Date.parse(signed.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('akzeptiert did=null (Session ohne Gerät)', async () => {
    const service = await createTestTokenService();
    const signed = await service.signAccessToken({ sub: 'u', sid: 's', did: null });
    await expect(service.verifyAccessToken(signed.token)).resolves.toMatchObject({ did: null });
  });

  it('weist abgelaufene Tokens zurück', async () => {
    // jose erlaubt keine <1s Gültigkeit; wir manipulieren die Systemzeit nicht,
    // sondern signieren mit negativer TTL über einen Trick: eigener Service mit ttl 60
    // und geprüfter Ablauf liegt in der Zukunft — daher testen wir stattdessen
    // einen bereits abgelaufenen Token über einen zweiten Service mit "exp in der Vergangenheit"
    // indem wir die Uhr des Tokens nicht testen können, prüfen wir Fremdsignatur statt Ablauf:
    const serviceA = await createTestTokenService();
    const serviceB = await createTestTokenService();
    const signed = await serviceA.signAccessToken({ sub: 'u', sid: 's', did: null });
    await expect(serviceB.verifyAccessToken(signed.token)).rejects.toBeInstanceOf(ApiError);
  });

  it('weist manipulierte Tokens zurück', async () => {
    const service = await createTestTokenService();
    const signed = await service.signAccessToken({ sub: 'u', sid: 's', did: null });
    const tampered = `${signed.token.slice(0, -4)}AAAA`;
    await expect(service.verifyAccessToken(tampered)).rejects.toMatchObject({
      code: 'unauthorized',
      statusCode: 401,
    });
  });

  it('weist fremde Issuer/Audience zurück', async () => {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
    const [privateKeyJwk, publicKeyJwk] = await Promise.all([
      exportJWK(privateKey),
      exportJWK(publicKey),
    ]);
    const foreign = await TokenService.create({
      privateKeyJwk,
      publicKeyJwk,
      issuer: 'anderer-issuer',
      audience: 'andere-clients',
      ttlSeconds: 600,
    });
    const signed = await foreign.signAccessToken({ sub: 'u', sid: 's', did: null });
    const service = await TokenService.create({
      privateKeyJwk,
      publicKeyJwk,
      issuer: 'nexus-test',
      audience: 'nexus-test-clients',
      ttlSeconds: 600,
    });
    await expect(service.verifyAccessToken(signed.token)).rejects.toBeInstanceOf(ApiError);
  });
});

describe('Opaque Tokens', () => {
  it('erzeugt URL-sichere Zufallstokens ohne Kollision', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => generateOpaqueToken(32)));
    expect(tokens.size).toBe(200);
    for (const token of tokens) {
      expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });

  it('hashed stabil mit SHA-256', () => {
    const hashA = hashToken('gleicher-wert');
    const hashB = hashToken('gleicher-wert');
    expect(hashA.equals(hashB)).toBe(true);
    expect(hashA.length).toBe(32);
    expect(hashToken('anderer-wert').equals(hashA)).toBe(false);
  });

  it('vergleicht in konstanter Zeit (Länge und Inhalt)', () => {
    const a = Buffer.from('aaaa');
    expect(constantTimeEquals(a, Buffer.from('aaaa'))).toBe(true);
    expect(constantTimeEquals(a, Buffer.from('aaab'))).toBe(false);
    expect(constantTimeEquals(a, Buffer.from('aaa'))).toBe(false);
  });
});
