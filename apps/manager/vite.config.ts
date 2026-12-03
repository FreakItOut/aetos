import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Nexus Server Control Center — Vite (Frontend unter `src/`, Build → `dist/`). */
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, strictPort: true },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
