import {
  DEVICE_INSTALL_HEADER,
  DEVICE_NAME_HEADER,
  DEVICE_PLATFORM_HEADER,
  type DevicePlatform,
} from '@nexus/protocol';

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  deviceName: string | null;
  devicePlatform: DevicePlatform;
  /** Stabile Installations-ID (Browser-Profil/App); null = Legacy-Client. */
  deviceInstallId: string | null;
}

interface MinimalRequest {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string | undefined };
}

function firstHeader(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

const PLATFORMS: ReadonlySet<string> = new Set([
  'web',
  'windows',
  'macos',
  'linux',
  'ios',
  'android',
  'unknown',
]);

export function requestMeta(request: MinimalRequest): RequestMeta {
  const rawPlatform = firstHeader(request.headers[DEVICE_PLATFORM_HEADER]);
  const devicePlatform = (
    rawPlatform && PLATFORMS.has(rawPlatform) ? rawPlatform : 'unknown'
  ) as DevicePlatform;

  const nameHeader = firstHeader(request.headers[DEVICE_NAME_HEADER]);
  const deviceName = nameHeader ? nameHeader.trim().slice(0, 64) : null;

  const installHeader = firstHeader(request.headers[DEVICE_INSTALL_HEADER]);
  const installCandidate = installHeader?.trim() ?? '';
  const deviceInstallId = /^[A-Za-z0-9_-]{8,64}$/.test(installCandidate) ? installCandidate : null;

  const userAgent = firstHeader(request.headers['user-agent']);
  const ip = request.ip ?? request.socket?.remoteAddress ?? null;

  return {
    ip,
    userAgent: userAgent ? userAgent.slice(0, 255) : null,
    deviceName,
    devicePlatform,
    deviceInstallId,
  };
}

/** "249.12.x.x"-artige Maskierung für Logs/Anzeige. */
export function maskIp(ip: string | null): string | null {
  if (!ip) return null;
  if (ip.includes(':')) {
    const parts = ip.split(':');
    return parts.slice(0, 4).join(':') + '::';
  }
  const parts = ip.split('.');
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.x.x`;
  }
  return ip;
}
