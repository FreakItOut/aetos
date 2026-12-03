import { describe, expect, it } from 'vitest';
import {
  buildConfig,
  hasErrors,
  isIpAddress,
  isTailnetIpv4,
  modeUrl,
  validateModeFields,
  validatePort,
  type WizardFieldValues,
} from '../src/lib/wizard';

function values(overrides: Partial<WizardFieldValues> = {}): WizardFieldValues {
  return {
    domain: 'chat.example.com',
    acmeEmail: 'admin@example.com',
    lanHost: 'nexus.local',
    httpPort: '80',
    httpsPort: '443',
    registrationOpen: true,
    livekitEnabled: true,
    dataDir: 'C:\\NexusServer',
    tailscaleHost: '',
    tailscaleIp: '',
    tailscaleUseCert: true,
    nativeNetwork: 'local',
    ...overrides,
  };
}

describe('Wizard-Validierung', () => {
  it('prüft Ports', () => {
    expect(validatePort('80')).toBe(true);
    expect(validatePort('65535')).toBe(true);
    expect(validatePort('0')).toBe(false);
    expect(validatePort('70000')).toBe(false);
    expect(validatePort('abc')).toBe(false);
  });

  it('public: Domain + ACME-Mail erforderlich und gültig', () => {
    expect(hasErrors(validateModeFields('public', values()))).toBe(false);
    expect(validateModeFields('public', values({ domain: '' })).domain).toMatch(/Domain/);
    expect(validateModeFields('public', values({ domain: 'keine domain' })).domain).toMatch(/Domain aus/);
    expect(validateModeFields('public', values({ acmeEmail: 'nope' })).acmeEmail).toMatch(/E-Mail/);
  });

  it('lan: Host erforderlich', () => {
    expect(validateModeFields('lan', values({ lanHost: '' })).lanHost).toMatch(/LAN/);
    expect(hasErrors(validateModeFields('lan', values()))).toBe(false);
  });

  it('gleiche Ports und ungültige Ports werden abgelehnt', () => {
    expect(validateModeFields('local', values({ httpsPort: '80' })).httpsPort).toMatch(/unterschiedlich/);
    expect(validateModeFields('local', values({ httpPort: '0' })).httpPort).toMatch(/1 und 65535/);
  });

  it('erkennt IPv4/IPv6 für die WebAuthn-Warnung', () => {
    expect(isIpAddress('192.168.1.20')).toBe(true);
    expect(isIpAddress('127.0.0.1')).toBe(true);
    expect(isIpAddress('999.1.1.1')).toBe(false);
    expect(isIpAddress('::1')).toBe(true);
    expect(isIpAddress('fe80::1')).toBe(true);
    expect(isIpAddress('nexus.local')).toBe(false);
    expect(isIpAddress('chat.example.com')).toBe(false);
  });

  it('tailscale: Host erforderlich, URL immer HTTPS (Port nur wenn abweichend)', () => {
    expect(validateModeFields('tailscale', values({ tailscaleHost: '' })).tailscaleHost).toMatch(/MagicDNS/);
    expect(modeUrl('tailscale', values({ tailscaleHost: 'server.tailnet.ts.net' }))).toBe(
      'https://server.tailnet.ts.net',
    );
    expect(
      modeUrl('tailscale', values({ tailscaleHost: 'server.tailnet.ts.net', tailscaleUseCert: false })),
    ).toBe('https://server.tailnet.ts.net');
    expect(
      modeUrl('tailscale', values({ tailscaleHost: 'server.tailnet.ts.net', httpsPort: '8443' })),
    ).toBe('https://server.tailnet.ts.net:8443');
  });

  it('erkennt Tailnet-Adressen (100.64.0.0/10)', () => {
    expect(isTailnetIpv4('100.64.0.5')).toBe(true);
    expect(isTailnetIpv4('100.127.255.254')).toBe(true);
    expect(isTailnetIpv4('100.63.0.1')).toBe(false);
    expect(isTailnetIpv4('100.128.0.1')).toBe(false);
    expect(isTailnetIpv4('192.168.1.10')).toBe(false);
    expect(isTailnetIpv4('abc')).toBe(false);
  });

  it('baut Native-Konfiguration mit Netzwerk und Feldern', () => {
    expect(buildConfig('native', values())).toMatchObject({
      mode: 'native',
      native: { network: 'local', ports: { http: 80, https: 443 } },
    });
    expect(
      buildConfig('native', values({ nativeNetwork: 'lan', lanHost: 'nexus.local', httpsPort: '8443' })),
    ).toMatchObject({
      native: { network: 'lan', lanHost: 'nexus.local', ports: { http: 80, https: 8443 } },
    });
    expect(
      buildConfig('native', values({ nativeNetwork: 'public', domain: 'chat.example.com', acmeEmail: 'a@b.de' })),
    ).toMatchObject({ native: { network: 'public', domain: 'chat.example.com', acmeEmail: 'a@b.de' } });
    expect(
      buildConfig('native', values({ nativeNetwork: 'tailscale', tailscaleHost: 'server.tailnet.ts.net' })),
    ).toMatchObject({
      native: { network: 'tailscale', tailscale: { host: 'server.tailnet.ts.net', useCert: true } },
    });
  });

  it('baut die Konfiguration passend zum Modus', () => {
    expect(buildConfig('local', values())).toMatchObject({
      mode: 'local',
      ports: { http: 80, https: 443 },
      dataDir: 'C:\\NexusServer',
    });
    expect(buildConfig('public', values())).toMatchObject({
      mode: 'public',
      domain: 'chat.example.com',
      acmeEmail: 'admin@example.com',
    });
    expect(buildConfig('lan', values())).toMatchObject({ mode: 'lan', lanHost: 'nexus.local' });
    expect(
      buildConfig('tailscale', values({ tailscaleHost: 'server.tailnet.ts.net', tailscaleIp: '100.1.2.3' })),
    ).toMatchObject({
      mode: 'tailscale',
      tailscale: { host: 'server.tailnet.ts.net', ip: '100.1.2.3', useCert: true },
    });
    expect(buildConfig('local', values())).not.toHaveProperty('domain');
    expect(modeUrl('local', values())).toBe('http://localhost:80');
    expect(modeUrl('public', values())).toBe('https://chat.example.com');
  });
});
