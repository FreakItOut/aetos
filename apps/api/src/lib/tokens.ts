import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { SignJWT, importJWK, jwtVerify, type JWK } from 'jose';
import { ApiError } from './errors';

/** jose v6 liefert CryptoKey (Web) ODER KeyObject (Node) — beides ist signierbar. */
type JwkKey = Awaited<ReturnType<typeof importJWK>>;

/** Opaker, kopierbarer Token (Refresh, WS-Ticket, MFA-Ticket …). */
export function generateOpaqueToken(byteLength = 32): string {
  return randomBytes(byteLength).toString('base64url');
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function constantTimeEquals(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface AccessTokenClaims {
  /** Nutzer-ID */
  sub: string;
  /** Session-ID */
  sid: string;
  /** Geräte-ID (kann fehlen, solange kein Gerät erfasst wurde) */
  did: string | null;
}

export interface SignedAccessToken {
  token: string;
  expiresAt: string;
}

export class TokenService {
  readonly #privateKey: JwkKey;
  readonly #publicKey: JwkKey;
  readonly #issuer: string;
  readonly #audience: string;
  readonly #ttlSeconds: number;

  private constructor(opts: {
    privateKey: JwkKey;
    publicKey: JwkKey;
    issuer: string;
    audience: string;
    ttlSeconds: number;
  }) {
    this.#privateKey = opts.privateKey;
    this.#publicKey = opts.publicKey;
    this.#issuer = opts.issuer;
    this.#audience = opts.audience;
    this.#ttlSeconds = opts.ttlSeconds;
  }

  static async create(opts: {
    privateKeyJwk: JWK;
    publicKeyJwk: JWK;
    issuer: string;
    audience: string;
    ttlSeconds: number;
  }): Promise<TokenService> {
    const [privateKey, publicKey] = await Promise.all([
      importJWK(opts.privateKeyJwk, 'EdDSA'),
      importJWK(opts.publicKeyJwk, 'EdDSA'),
    ]);
    return new TokenService({
      privateKey,
      publicKey,
      issuer: opts.issuer,
      audience: opts.audience,
      ttlSeconds: opts.ttlSeconds,
    });
  }

  get ttlSeconds(): number {
    return this.#ttlSeconds;
  }

  async signAccessToken(claims: AccessTokenClaims): Promise<SignedAccessToken> {
    const issuedAt = Math.floor(Date.now() / 1000);
    const expiresAtSeconds = issuedAt + this.#ttlSeconds;
    const token = await new SignJWT({ sid: claims.sid, did: claims.did })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT' })
      .setSubject(claims.sub)
      .setIssuer(this.#issuer)
      .setAudience(this.#audience)
      .setIssuedAt(issuedAt)
      .setExpirationTime(expiresAtSeconds)
      .sign(this.#privateKey);
    return { token, expiresAt: new Date(expiresAtSeconds * 1000).toISOString() };
  }

  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.#publicKey, {
        issuer: this.#issuer,
        audience: this.#audience,
        algorithms: ['EdDSA'],
      });
      const sub = payload.sub;
      const sid = payload['sid'];
      const did = payload['did'];
      if (typeof sub !== 'string' || typeof sid !== 'string') {
        throw new Error('Claims unvollständig');
      }
      return { sub, sid, did: typeof did === 'string' ? did : null };
    } catch {
      throw ApiError.unauthorized('Token ungültig oder abgelaufen.');
    }
  }
}
