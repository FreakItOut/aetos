import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCodes } from '@nexus/protocol';
import { ApiError } from '../lib/errors';
import type { TokenService } from '../lib/tokens';
import type { SessionService } from '../services/session-service';

export interface AuthContext {
  userId: string;
  sessionId: string;
  deviceId: string | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Wird von `createAuthenticate` gesetzt; null, wenn nicht angemeldet. */
    auth: AuthContext | null;
  }
}

export interface AuthenticateDeps {
  tokens: TokenService;
  sessions: SessionService;
}

/**
 * preHandler für geschützte Routen:
 * Bearer-Token prüfen (EdDSA-JWT) und sofort wirksame Widerrufe über den
 * Redis-Marker abfangen.
 */
export function createAuthenticate(deps: AuthenticateDeps) {
  return async function authenticate(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    request.auth = null;
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Bearer-Token fehlt.');
    }
    const token = header.slice('Bearer '.length).trim();
    if (token.length === 0) throw ApiError.unauthorized('Leerer Bearer-Token.');

    const claims = await deps.tokens.verifyAccessToken(token);
    if (await deps.sessions.isSessionRevoked(claims.sid)) {
      throw new ApiError(
        ErrorCodes.SESSION_REVOKED,
        401,
        'Diese Sitzung wurde beendet.',
      );
    }
    request.auth = { userId: claims.sub, sessionId: claims.sid, deviceId: claims.did };
  };
}

/** In Handlern aufrufen, wenn Authentifizierung garantiert ist. */
export function requireAuth(request: FastifyRequest): AuthContext {
  const auth = request.auth;
  if (!auth) throw ApiError.unauthorized();
  return auth;
}
