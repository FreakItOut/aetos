# Nexus API — Produktions-Image (Build-Context = Repo-Root)
#
#   docker build -f apps/api/Dockerfile -t nexus-api:prod .
#
# Multi-Stage: Build (pnpm, tsup) → schlankes Runtime-Deploy via `pnpm deploy`.
# Enthält die nativen glibc-Bindings von @node-rs/argon2 (bookworm-slim passt).

FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable

WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @nexus/api... build
# Isoliertes Runtime-Paket (nur Prod-Dependencies, inkl. nativer Bindings).
RUN pnpm --filter @nexus/api deploy --prod --legacy /deploy

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app

# Runtime-Artefakte: gebündelte API, Migrationen, Prod-node_modules.
COPY --from=build /deploy ./
# Dev-Reste aus dem Deploy entfernen (keine .env, kein Quellcode, keine Tests).
RUN rm -rf .env .env.example src test .turbo drizzle.config.ts tsup.config.ts vitest.config.ts tsconfig.json \
    && groupadd --system --gid 1001 nexus \
    && useradd --system --uid 1001 --gid nexus --home-dir /app nexus \
    && chown -R nexus:nexus /app

USER nexus
EXPOSE 8080

# Liveness (ohne curl/wget in slim): Node fetch auf /healthz.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
