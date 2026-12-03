import type { Mode, NativeNetwork, ServerConfig } from './ipc';

export interface WizardFieldValues {
  domain: string;
  acmeEmail: string;
  lanHost: string;
  httpPort: string;
  httpsPort: string;
  registrationOpen: boolean;
  livekitEnabled: boolean;
  dataDir: string;
  tailscaleHost: string;
  tailscaleIp: string;
  tailscaleUseCert: boolean;
  nativeNetwork: NativeNetwork;
}

export type FieldErrors = Partial<
  Record<'domain' | 'acmeEmail' | 'lanHost' | 'httpPort' | 'httpsPort' | 'tailscaleHost', string>
>;

const HOSTNAME_PATTERN = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IPV4_PATTERN = /^\d{1,3}(\.\d{1,3}){3}$/;

export function isIpAddress(host: string): boolean {
  const value = host.trim();
  if (IPV4_PATTERN.test(value)) {
    return value.split('.').every((part) => {
      const octet = Number(part);
      return Number.isInteger(octet) && octet >= 0 && octet <= 255;
    });
  }
  // IPv6 (vereinfacht: mehrere Doppelpunkte, Hex-Gruppen).
  return value.includes(':') && /^[0-9a-f:]+$/i.test(value);
}

/** Tailnet-Adresse: 100.64.0.0/10 (CGNAT). */
export function isTailnetIpv4(value: string): boolean {
  const match = value.trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (match === null) return false;
  const octets = match.slice(1).map(Number);
  if (!octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255)) return false;
  const [first, second] = octets;
  return first === 100 && second !== undefined && second >= 64 && second <= 127;
}

export function validatePort(value: string): boolean {
  if (!/^\d+$/.test(value.trim())) return false;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function validateModeFields(mode: Mode, values: WizardFieldValues): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === 'public') {
    if (values.domain.trim() === '') errors.domain = 'Bitte eine Domain angeben.';
    else if (!HOSTNAME_PATTERN.test(values.domain.trim())) errors.domain = 'Das sieht nicht wie eine Domain aus (z. B. chat.example.com).';
    if (values.acmeEmail.trim() === '') errors.acmeEmail = 'Bitte eine E-Mail für das TLS-Zertifikat angeben.';
    else if (!EMAIL_PATTERN.test(values.acmeEmail.trim())) errors.acmeEmail = 'Bitte eine gültige E-Mail-Adresse angeben.';
  }
  if (mode === 'lan' && values.lanHost.trim() === '') {
    errors.lanHost = 'Bitte den Namen oder die IP dieses Servers im LAN angeben.';
  }
  if (mode === 'tailscale' && values.tailscaleHost.trim() === '') {
    errors.tailscaleHost = 'Bitte MagicDNS-Namen oder Tailscale-IP angeben.';
  }
  if (!validatePort(values.httpPort)) errors.httpPort = 'HTTP-Port muss zwischen 1 und 65535 liegen.';
  if (!validatePort(values.httpsPort)) errors.httpsPort = 'HTTPS-Port muss zwischen 1 und 65535 liegen.';
  if (!errors.httpPort && !errors.httpsPort && values.httpPort.trim() === values.httpsPort.trim()) {
    errors.httpsPort = 'HTTPS- und HTTP-Port müssen unterschiedlich sein.';
  }
  return errors;
}

export function hasErrors(errors: FieldErrors): boolean {
  return Object.keys(errors).length > 0;
}

export function buildConfig(mode: Mode, values: WizardFieldValues): ServerConfig {
  return {
    mode,
    ...(mode === 'public'
      ? { domain: values.domain.trim(), acmeEmail: values.acmeEmail.trim() }
      : {}),
    ...(mode === 'lan' ? { lanHost: values.lanHost.trim() } : {}),
    ...(mode === 'tailscale'
      ? {
          tailscale: {
            host: values.tailscaleHost.trim(),
            ...(values.tailscaleIp.trim() !== '' ? { ip: values.tailscaleIp.trim() } : {}),
            useCert: values.tailscaleUseCert,
          },
        }
      : {}),
    ...(mode === 'native'
      ? {
          native: {
            network: values.nativeNetwork,
            ports: { http: Number(values.httpPort), https: Number(values.httpsPort) },
            ...(values.nativeNetwork === 'lan' ? { lanHost: values.lanHost.trim() } : {}),
            ...(values.nativeNetwork === 'public'
              ? { domain: values.domain.trim(), acmeEmail: values.acmeEmail.trim() }
              : {}),
            ...(values.nativeNetwork === 'tailscale'
              ? {
                  tailscale: {
                    host: values.tailscaleHost.trim(),
                    ...(values.tailscaleIp.trim() !== '' ? { ip: values.tailscaleIp.trim() } : {}),
                    useCert: values.tailscaleUseCert,
                  },
                }
              : {}),
          },
        }
      : {}),
    ports: { http: Number(values.httpPort), https: Number(values.httpsPort) },
    registrationOpen: values.registrationOpen,
    livekit: { enabled: values.livekitEnabled },
    dataDir: values.dataDir.trim(),
  };
}

export const MODE_INFO: Record<Mode, { title: string; description: string; pros: string; cons: string }> = {
  local: {
    title: 'Lokal (empfohlen)',
    description: 'Nur auf diesem PC erreichbar (127.0.0.1); keine Ports im LAN.',
    pros: 'Am einfachsten: starten und im Browser öffnen.',
    cons: 'Andere Geräte im Netzwerk können nicht verbinden.',
  },
  lan: {
    title: 'LAN',
    description: 'Andere Geräte im selben Netzwerk dürfen verbinden. HTTPS mit eigener CA.',
    pros: 'Handy/Tablet im WLAN nutzen.',
    cons: 'Geräte müssen der eigenen CA einmalig vertrauen.',
  },
  public: {
    title: 'Öffentlich',
    description:
      'Über eine Domain aus dem Internet erreichbar. Domain zeigt auf diesen Server, Ports 80/443 müssen erreichbar sein. HTTPS via Let’s Encrypt.',
    pros: 'Von überall erreichbar (Portfreigabe 80/443 nötig).',
    cons: 'Bei ACME-Fehlern Domain/DNS prüfen. Mehr Angriffsfläche: Portfreigabe und Firewall pflegen.',
  },
  tailscale: {
    title: 'Tailscale (privat, keine offenen Ports)',
    description:
      'Erreichbar nur über dein Tailscale-Netz (VPN). Keine Portfreigabe im Router; HTTPS über Tailscale-Zertifikat.',
    pros: 'Privat und ohne offene Ports; gut für Freunde/Team.',
    cons: 'Alle Geräte brauchen Tailscale. HTTPS muss in der Admin-Konsole aktiviert sein.',
  },
  native: {
    title: 'Nativ (ohne Docker, experimentell)',
    description:
      'Windows-only. Dienste laufen direkt als Prozesse. Binaries werden geladen (~500 MB), ca. 430 MB RAM.',
    pros: 'Kein Docker nötig; nur 127.0.0.1, HTTP 18080.',
    cons: 'Experimentell: keine Dienste-/Autostart-Verwaltung in dieser Version. Empfehlung bleibt Lokal/Docker.',
  },
};

export function modeUrl(mode: Mode, values: WizardFieldValues): string {
  if (mode === 'public') return `https://${values.domain.trim() || 'deine-domain.tld'}`;
  if (mode === 'lan') return `https://${values.lanHost.trim() || 'server.local'}:${values.httpsPort}`;
  if (mode === 'tailscale') {
    const host = values.tailscaleHost.trim() || 'server.tailnet.ts.net';
    const port = values.httpsPort.trim();
    // Immer HTTPS: `tailscale cert` oder `tls internal` (eigene CA) serverseitig.
    return port !== '' && port !== '443' ? `https://${host}:${port}` : `https://${host}`;
  }
  if (mode === 'native') return 'http://127.0.0.1:18080';
  return `http://localhost:${values.httpPort}`;
}

export const STEP_TITLES = [
  'Voraussetzungen',
  'Betriebsmodus',
  'Einstellungen',
  'Zusammenfassung',
  'Administrator',
  'Verbinden',
] as const;
