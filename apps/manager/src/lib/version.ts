/**
 * Versionen zur Build-Zeit. Die Werte kommen aus `vite.config.ts` (`define`), damit
 * keine generierten oder gitignorierten Dateien importiert werden müssen.
 * Fehlt eine Konstante (z. B. in Vitest), wird „unbekannt“ angezeigt.
 */

export const UNKNOWN_VERSION = 'unbekannt';

export function normalizeVersion(value: string | undefined): string {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : UNKNOWN_VERSION;
}

export const APP_VERSION: string = normalizeVersion(
  typeof __NEXUS_APP_VERSION__ === 'string' ? __NEXUS_APP_VERSION__ : undefined,
);

export const API_VERSION: string = normalizeVersion(
  typeof __NEXUS_API_VERSION__ === 'string' ? __NEXUS_API_VERSION__ : undefined,
);

export const SERVER_VERSION: string = normalizeVersion(
  typeof __NEXUS_SERVER_VERSION__ === 'string' ? __NEXUS_SERVER_VERSION__ : undefined,
);
