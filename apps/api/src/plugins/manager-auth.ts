import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ErrorCodes } from '@nexus/protocol';
import type { AppConfig } from '../config';
import { ApiError } from '../lib/errors';

/**
 * Admin-Authentifizierung für den lokalen Händler.
 *
 * Bewusst kein JWT, keine Session, kein Rollen-System: Nur die statischen
 * Manager-Tokens aus der Server-Umgebung zählen (`MANAGER_TOKEN` **und/oder**
 * `NEXUS_MANAGER_TOKEN`). Tokens werden nie geloggt (Authorization-Header ist
 * im Logger redigiert) und nie auditiert.
 */
export function isManagerTokenValid(
  expected: string | readonly string[] | null,
  provided: string | null,
): boolean {
  if (!provided) return false;
  const expectedTokens = typeof expected === 'string' ? [expected] : (expected ?? []);
  if (expectedTokens.length === 0) return false;

  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  let valid = false;
  for (const token of expectedTokens) {
    if (!token) continue;
    const expectedDigest = createHash('sha256').update(token, 'utf8').digest();
    valid = timingSafeEqual(expectedDigest, providedDigest) || valid;
  }
  return valid;
}

export function createRequireManager(config: Pick<AppConfig, 'managerTokens'>) {
  return async function requireManager(
    request: FastifyRequest,
    _reply: FastifyReply,
  ): Promise<void> {
    const header = request.headers.authorization;
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) {
      throw managerUnauthorized();
    }
    const token = header.slice('Bearer '.length).trim();
    if (!isManagerTokenValid(config.managerTokens, token)) {
      throw managerUnauthorized();
    }
  };
}

function managerUnauthorized(): ApiError {
  return new ApiError(
    ErrorCodes.MANAGER_UNAUTHORIZED,
    401,
    'Manager-Token fehlt oder ist ungültig.',
  );
}
