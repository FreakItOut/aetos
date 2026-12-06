import type { DevicePlatform } from '@nexus/protocol';
import type { GatewayEvent } from '../ws/pubsub';
import type { NotifyNewDeviceInput } from './push-service';

/** Beschreibt einen Login von einem neuen Gerät (ohne Secrets). */
export interface NewDeviceLogin {
  userId: string;
  deviceId: string;
  name: string;
  platform: DevicePlatform;
  at: Date;
}

export interface DeviceNotifierDeps {
  events: { publishGatewayEvent(event: GatewayEvent): Promise<void> };
  /** Optional: Web Push ist auf manchen Servern deaktiviert. */
  push?: { notifyNewDevice(input: NotifyNewDeviceInput): Promise<void> };
  log?: { warn: (obj: unknown, msg?: string) => void };
}

/**
 * Informiert die **anderen** aktiven Geräte eines Nutzers, dass sich ein neues
 * Gerät angemeldet hat (`device.new` per WS + optional Web Push).
 *
 * Bewusst nur eine Meldung — es wird nichts blockiert oder freigegeben
 * (kein Lockout-Risiko). Fehler beim Melden dürfen den Login nie verhindern,
 * daher werden beide Kanäle einzeln abgefangen.
 */
export class DeviceNotifier {
  constructor(private readonly deps: DeviceNotifierDeps) {}

  async announceNewLogin(login: NewDeviceLogin): Promise<void> {
    try {
      await this.deps.events.publishGatewayEvent({
        type: 'device',
        variant: 'new',
        deviceId: login.deviceId,
        name: login.name,
        platform: login.platform,
        at: login.at.toISOString(),
        userIds: [login.userId],
        // Kein Echo an das neue Gerät selbst.
        excludeDeviceId: login.deviceId,
      });
    } catch (error) {
      this.deps.log?.warn({ err: error }, 'device.new WS-Event fehlgeschlagen');
    }

    if (!this.deps.push) return;
    // Fire-and-forget wie bei Anrufen: Web-Push (Netzwerk) darf den Login
    // nicht verzögern; Fehler werden nur geloggt.
    void this.deps.push
      .notifyNewDevice({
        userId: login.userId,
        deviceId: login.deviceId,
        deviceName: login.name,
        platform: login.platform,
      })
      .catch((error: unknown) => {
        this.deps.log?.warn({ err: error }, 'device.new Web-Push fehlgeschlagen');
      });
  }
}
