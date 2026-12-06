/**
 * Zustand für Geräte-Sicherheitshinweise.
 *
 * Dedupe bewusst pro App-Sitzung (nicht pro Route/Mount): Wer den Hinweis
 * schließt und zwischen Chat und Einstellungen wechselt, bekommt ihn für
 * dasselbe Gerät nicht erneut. Ein Reload ist eine neue Sitzung.
 */

export interface NewDeviceAlert {
  deviceId: string;
  name: string;
  platform: string;
}

const alertedDeviceIds = new Set<string>();

export function wasDeviceAlertSeen(deviceId: string): boolean {
  return alertedDeviceIds.has(deviceId);
}

export function markDeviceAlertSeen(deviceId: string): void {
  alertedDeviceIds.add(deviceId);
}

/** Nur für Tests/Logout: Dedupe-Zustand verwerfen. */
export function resetDeviceAlertSeen(): void {
  alertedDeviceIds.clear();
}
