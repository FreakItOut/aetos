/// <reference types="vite/client" />

/**
 * Build-Zeit-Konstanten aus `vite.config.ts`.
 * Sind in Tests/Storybook nicht definiert – die Helfer in `lib/version.ts` fallen dann
 * auf „unbekannt“ zurück.
 */
declare const __NEXUS_APP_VERSION__: string | undefined;
declare const __NEXUS_API_VERSION__: string | undefined;
declare const __NEXUS_SERVER_VERSION__: string | undefined;
