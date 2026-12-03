import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { healthResponseSchema } from '@nexus/protocol';
import type { AppServices } from '../services/container';

const SERVICE_NAME = 'nexus-api';
const SERVICE_VERSION = '0.1.0';

interface CheckResult {
  ok: boolean;
  latencyMs: number | null;
}

async function timed(check: () => Promise<unknown>, timeoutMs = 2_500): Promise<CheckResult> {
  const startedAt = Date.now();
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout nach ${timeoutMs} ms`)), timeoutMs),
      ),
    ]);
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch {
    return { ok: false, latencyMs: Date.now() - startedAt };
  }
}

export function healthRoutes(services: AppServices): FastifyPluginAsyncZod {
  return async (app) => {
    // Liveness: Prozess läuft (für Docker/Caddy-Healthchecks).
    app.get(
      '/healthz',
      { schema: { response: { 200: healthResponseSchema } } },
      async () => ({
        status: 'ok' as const,
        name: SERVICE_NAME,
        version: SERVICE_VERSION,
        uptimeSeconds: Math.round(process.uptime()),
        checks: {},
      }),
    );

    // Readiness: Abhängigkeiten erreichbar.
    app.get(
      '/readyz',
      {
        schema: { response: { 200: healthResponseSchema, 503: healthResponseSchema } },
      },
      async (_request, reply) => {
        const [postgres, redis] = await Promise.all([
          timed(() => services.pool.query('select 1')),
          timed(() => services.redis.ping()),
        ]);
        const checks = { postgres, redis };
        const ok = postgres.ok && redis.ok;
        return reply.status(ok ? 200 : 503).send({
          status: ok ? ('ok' as const) : ('degraded' as const),
          name: SERVICE_NAME,
          version: SERVICE_VERSION,
          uptimeSeconds: Math.round(process.uptime()),
          checks,
        });
      },
    );
  };
}
