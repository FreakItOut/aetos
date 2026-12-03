import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', migrate: 'src/db/migrate.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  // interne Workspace-Pakete (TS-Quellen) mitbündeln
  noExternal: [/^@nexus\//],
  dts: false,
});
