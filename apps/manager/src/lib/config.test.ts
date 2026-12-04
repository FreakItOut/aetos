import { describe, expect, it } from 'vitest';
import type { EffectiveConfig } from './ipc';
import { configExportName, configJson, configRows } from './config';

const CONFIG: EffectiveConfig = {
  mode: 'native',
  network: 'tailscale',
  listenHost: 'nexus.tailnet.ts.net',
  baseUrl: 'https://nexus.tailnet.ts.net',
  httpPort: 80,
  httpsPort: 443,
  livekitEnabled: true,
  tailscaleHost: 'nexus.tailnet.ts.net',
  dataDir: 'C:\\ProgramData\\Nexus',
  registrationOpen: false,
  domain: null,
  acmeEmail: 'a***@example.com',
  warnings: ['Native-Modus ist experimentell.'],
};

describe('Konfigurations-Ansicht', () => {
  it('baut die erwarteten Zeilen ohne Secrets', () => {
    const rows = configRows(CONFIG);
    const byId = new Map(rows.map((row) => [row.id, row.value]));
    expect(byId.get('mode')).toBe('Native');
    expect(byId.get('network')).toBe('Tailscale');
    expect(byId.get('ports')).toBe('80 / 443');
    expect(byId.get('livekit')).toBe('aktiv');
    expect(byId.get('tailscale-host')).toBe('nexus.tailnet.ts.net');
    expect(byId.get('data-dir')).toBe('C:\\ProgramData\\Nexus');
    expect(byId.get('acme-email')).toBe('a***@example.com');
    const json = configJson(CONFIG);
    expect(json).not.toContain('password');
    expect(json).not.toContain('token');
  });

  it('zeigt fehlende Werte als Strich und formatiert Ports', () => {
    const rows = configRows({
      ...CONFIG,
      listenHost: null,
      tailscaleHost: null,
      domain: null,
      acmeEmail: null,
      livekitEnabled: false,
      httpPort: 8080,
      httpsPort: 8443,
    });
    const byId = new Map(rows.map((row) => [row.id, row.value]));
    expect(byId.get('listen-host')).toBe('—');
    expect(byId.get('tailscale-host')).toBe('—');
    expect(byId.get('acme-email')).toBe('—');
    expect(byId.get('livekit')).toBe('aus');
    expect(byId.get('ports')).toBe('8080 / 8443');
  });

  it('erzeugt einen stabilen Export-Dateinamen', () => {
    expect(configExportName(new Date('2026-12-04T10:00:00Z'))).toBe(
      'nexus-konfiguration-2026-12-04.json',
    );
  });
});
