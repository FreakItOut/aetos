/**
 * Reine Darstellung der effektiven Server-Konfiguration (read-only).
 * Die Werte kommen bereits redigiert aus dem Backend; hier werden nur
 * Labels und Zeilen gebaut, damit die Ansicht ohne IPC testbar bleibt.
 */

import type { EffectiveConfig } from './ipc';

export interface ConfigRow {
  id: string;
  label: string;
  value: string;
}

const MODE_LABELS: Record<string, string> = {
  local: 'Lokal',
  lan: 'LAN',
  public: 'Öffentlich',
  tailscale: 'Tailscale',
  native: 'Native',
};

const NETWORK_LABELS: Record<string, string> = {
  local: 'Nur lokal (127.0.0.1)',
  lan: 'LAN',
  tailscale: 'Tailscale',
  public: 'Öffentlich',
};

function orDash(value: string | null | undefined): string {
  return value === null || value === undefined || value.trim() === '' ? '—' : value;
}

export function configRows(config: EffectiveConfig): ConfigRow[] {
  return [
    { id: 'mode', label: 'Modus', value: MODE_LABELS[config.mode] ?? config.mode },
    { id: 'network', label: 'Netzwerk', value: NETWORK_LABELS[config.network] ?? config.network },
    { id: 'base-url', label: 'Adresse', value: orDash(config.baseUrl) },
    { id: 'listen-host', label: 'Bind-Host', value: orDash(config.listenHost) },
    { id: 'ports', label: 'Ports (HTTP / HTTPS)', value: `${config.httpPort} / ${config.httpsPort}` },
    { id: 'livekit', label: 'LiveKit', value: config.livekitEnabled ? 'aktiv' : 'aus' },
    { id: 'tailscale-host', label: 'Tailscale-Host', value: orDash(config.tailscaleHost) },
    { id: 'data-dir', label: 'Datenverzeichnis', value: orDash(config.dataDir) },
    {
      id: 'registration',
      label: 'Registrierung',
      value: config.registrationOpen ? 'offen' : 'geschlossen',
    },
    { id: 'domain', label: 'Domain', value: orDash(config.domain) },
    { id: 'acme-email', label: 'ACME-E-Mail', value: orDash(config.acmeEmail) },
  ];
}

/** JSON-Export (bereits redigiert); keine zusätzlichen Felder. */
export function configJson(config: EffectiveConfig): string {
  return JSON.stringify(config, null, 2);
}

/** Dateiname für den Export, z. B. `nexus-konfiguration-2026-12-04.json`. */
export function configExportName(date: Date = new Date()): string {
  const stamp = date.toISOString().slice(0, 10);
  return `nexus-konfiguration-${stamp}.json`;
}
