import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import managerPackage from './package.json' with { type: 'json' };
import apiPackage from '../api/package.json' with { type: 'json' };

/** Nexus Server Control Center – Vite (Frontend unter `src/`, Build → `dist/`). */
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, strictPort: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  define: {
    __NEXUS_APP_VERSION__: JSON.stringify(managerPackage.version),
    __NEXUS_API_VERSION__: JSON.stringify(apiPackage.version),
    // Der Manager bündelt die API; ohne eigenes Server-Paket ist das die passende Version.
    __NEXUS_SERVER_VERSION__: JSON.stringify(apiPackage.version),
  },
});
