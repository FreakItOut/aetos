import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config';

/**
 * Refresh-Token liegt in einem HttpOnly-Cookie, dessen Pfad auf die
 * Auth-Endpunkte begrenzt ist (geringere Angriffsfläche, kein Absenden
 * bei jeder API-Anfrage).
 *
 * Produktion: Name "__Host-nexus_refresh" + Secure + Path=/ setzen.
 *
 * SameSite: Im Browser (Same-Origin) genügt `Lax`. Die Desktop-App läuft unter
 * `tauri://localhost` / `http(s)://tauri.localhost` und ruft die API absolut auf
 * → cross-site. Dort braucht das Cookie `SameSite=None; Secure`, sonst wird es
 * bei `POST /auth/refresh` nicht gesendet und der Nutzer fliegt nach 10 min raus.
 */
export const REFRESH_COOKIE_PATH = '/api/v1/auth';

const TAURI_HOST = 'tauri.localhost';
/** `__Host-`-Cookies verlangen Path=/, Secure und keinen Domain-Attribut. */
const HOST_COOKIE_PREFIX = '__Host-';

export function isHostCookie(config: AppConfig): boolean {
  return config.sessionCookie.name.startsWith(HOST_COOKIE_PREFIX);
}

/** `__Host-` → "/" (RFC 6265bis), sonst der begrenzte Auth-Pfad. */
export function refreshCookiePath(config: AppConfig): string {
  return isHostCookie(config) ? '/' : REFRESH_COOKIE_PATH;
}

/** Erkennt Tauri-WebView-Origins per URL-Parsing (kein String-Prefix-Raten). */
export function isTauriOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false;
  try {
    const url = new URL(origin);
    if (url.protocol === 'tauri:' && url.hostname === 'localhost') return true;
    return url.hostname === TAURI_HOST && (url.protocol === 'http:' || url.protocol === 'https:');
  } catch {
    return false;
  }
}

interface CookieSecurity {
  sameSite: 'lax' | 'none';
  secure: boolean;
}

/** Origin-abhängige SameSite/Secure-Attribute (für Set **und** Clear identisch). */
export function refreshCookieSecurity(
  config: AppConfig,
  origin: string | undefined | null,
): CookieSecurity {
  if (isTauriOrigin(origin)) return { sameSite: 'none', secure: true };
  return { sameSite: 'lax', secure: config.sessionCookie.secure };
}

export function setRefreshCookie(reply: FastifyReply, config: AppConfig, token: string): void {
  const security = refreshCookieSecurity(config, reply.request?.headers.origin);
  const hostCookie = isHostCookie(config);
  reply.setCookie(config.sessionCookie.name, token, {
    path: refreshCookiePath(config),
    httpOnly: true,
    // `__Host-` verlangt Secure; Set-Cookie muss sonst abgelehnt werden.
    secure: hostCookie ? true : security.secure,
    sameSite: security.sameSite,
    maxAge: config.refreshTokenTtlDays * 24 * 60 * 60,
    ...(!hostCookie && config.sessionCookie.domain ? { domain: config.sessionCookie.domain } : {}),
  });
}

export function clearRefreshCookie(reply: FastifyReply, config: AppConfig): void {
  const security = refreshCookieSecurity(config, reply.request?.headers.origin);
  const hostCookie = isHostCookie(config);
  reply.clearCookie(config.sessionCookie.name, {
    path: refreshCookiePath(config),
    httpOnly: true,
    secure: hostCookie ? true : security.secure,
    sameSite: security.sameSite,
    ...(!hostCookie && config.sessionCookie.domain ? { domain: config.sessionCookie.domain } : {}),
  });
}

export function readRefreshCookie(request: FastifyRequest, config: AppConfig): string | null {
  const raw = request.cookies[config.sessionCookie.name];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}
