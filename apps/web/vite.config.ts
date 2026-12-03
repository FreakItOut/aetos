import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Node-Env ohne `@types/node` in diesem Paket. */
const env =
  (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};

function resolvePort(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 5173;
}

function toWsUrl(url: string): string {
  if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`;
  if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`;
  return url;
}

const port = resolvePort(env.VITE_PORT);
const apiProxy = env.VITE_API_PROXY ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port,
    // E2E darf nicht heimlich auf einen anderen Port ausweichen.
    strictPort: true,
    // Same-Origin im Dev: API und WebSocket werden an den Fastify-Server proxied.
    proxy: {
      '/api': { target: apiProxy },
      '/ws': { target: toWsUrl(apiProxy), ws: true },
    },
  },
  build: {
    sourcemap: true,
  },
});
