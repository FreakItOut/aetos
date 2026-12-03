import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import {
  DEVICE_INSTALL_HEADER,
  DEVICE_NAME_HEADER,
  DEVICE_PLATFORM_HEADER,
  ErrorCodes,
} from '@nexus/protocol';
import type { AppConfig } from '../config';
import { ApiError } from '../lib/errors';
import type { RedisClient } from '../redis';

export interface SecurityDeps {
  config: AppConfig;
  /** Redis-Store für globale Rate-Limits; null = In-Memory (nur Tests/Dev ohne Redis). */
  rateLimitRedis: RedisClient | null;
}

/**
 * Transport-Härtung: Security-Header, CORS-Allowlist, Cookies,
 * WebSocket-Limits, globales Rate-Limit und ein Origin-Check gegen CSRF
 * bei zustandsändernden Requests.
 */
export async function registerSecurity(app: FastifyInstance, deps: SecurityDeps): Promise<void> {
  const { config, rateLimitRedis } = deps;

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        // Die API liefert ausschließlich JSON — nichts darf geladen werden.
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    hsts: config.env === 'production' ? { maxAge: 63_072_000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });

  await app.register(cors, {
    origin: config.webOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'content-type',
      'authorization',
      'x-requested-with',
      DEVICE_NAME_HEADER,
      DEVICE_PLATFORM_HEADER,
      DEVICE_INSTALL_HEADER,
    ],
    exposedHeaders: ['x-request-id'],
    maxAge: 600,
  });

  await app.register(cookie);

  await app.register(websocket, {
    options: { maxPayload: 256 * 1024 },
  });

  if (!config.rateLimitDisabled) {
    await app.register(rateLimit, {
      global: true,
      max: 300,
      timeWindow: '1 minute',
      nameSpace: 'rl:',
      continueExceeding: true,
      keyGenerator: (request) => request.ip,
      ...(rateLimitRedis ? { redis: rateLimitRedis } : {}),
      // Der Rückgabewert läuft als Fehler durch den zentralen Error-Handler:
      // statusCode + code + message machen daraus eine saubere 429-Antwort.
      errorResponseBuilder: (_request, context) => ({
        statusCode: 429,
        code: ErrorCodes.RATE_LIMITED,
        message: `Zu viele Anfragen — bitte in ${Math.ceil(Number(context.ttl) / 1000)} s erneut versuchen.`,
      }),
    });
  }

  /**
   * CSRF-Schutz: Browser senden bei Cross-Site-POSTs einen fremden Origin.
   * Requests ohne Origin (Server-zu-Server, Desktop-Kern, Tests) sind nicht
   * CSRF-anfällig und werden durchgelassen.
   */
  app.addHook('onRequest', async (request) => {
    const method = request.method.toUpperCase();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || origin.length === 0) return;
    if (!config.webOrigins.includes(origin)) {
      throw ApiError.forbidden('Origin ist nicht erlaubt.');
    }
  });
}
