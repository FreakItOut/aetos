import type { Device, DevicePlatform, SessionBundle, SessionInfo } from '@nexus/protocol';
import type { DeviceRow, UserRow } from '../db/schema';
import type { SessionCreation } from '../services/session-service';
import { UserService } from '../services/user-service';

const KNOWN_PLATFORMS: ReadonlySet<string> = new Set([
  'web',
  'windows',
  'macos',
  'linux',
  'ios',
  'android',
  'unknown',
]);

export function toDeviceDto(row: DeviceRow, currentDeviceId: string | null): Device {
  const platform = (KNOWN_PLATFORMS.has(row.platform)
    ? row.platform
    : 'unknown') as DevicePlatform;
  return {
    id: row.id,
    name: row.name,
    platform,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    current: row.id === currentDeviceId,
  };
}

export function toSessionBundle(
  creation: SessionCreation,
  user: UserRow,
): SessionBundle {
  return {
    status: 'ok',
    accessToken: {
      token: creation.accessToken.token,
      expiresAt: creation.accessToken.expiresAt,
    },
    user: UserService.toPublicUser(user),
    device: creation.device ? toDeviceDto(creation.device, creation.device.id) : null,
    // Phase 2 (E2EE): Verifikationsstatus des Geräts; bis dahin gilt jedes
    // angemeldete Gerät als dem Nutzer zugeordnet.
    deviceVerified: true,
  };
}

export function toSessionInfo(session: SessionInfo): SessionInfo {
  return session;
}
