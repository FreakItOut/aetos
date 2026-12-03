/**
 * Installations-ID dieses Browser-Profils/App-Stalls.
 *
 * Die serverseitige Geräte-Identität wird nur über Name+Plattform gruppiert;
 * zwei gleiche Browser bekämen sonst dieselbe `deviceId` bei unterschiedlicher
 * E2EE-Identität. Die Installations-ID unterscheidet die Installationen.
 */

export const INSTALL_ID_STORAGE_KEY = 'nexus.device.install';
export const INSTALL_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

/** Fallback, wenn `localStorage` fehlt/blockiert ist (nur im Speicher). */
let memoryInstallId: string | null = null;

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function newInstallId(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === 'function') return cryptoObj.randomUUID();
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    cryptoObj.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  // Letzter Fallback (kein WebCrypto): zeitbasiert, aber gültiges Format.
  const random = Math.random().toString(36).slice(2, 12);
  return `fallback${Date.now().toString(36)}${random}`.slice(0, 64);
}

function persist(id: string): void {
  memoryInstallId = id;
  try {
    storage()?.setItem(INSTALL_ID_STORAGE_KEY, id);
  } catch {
    // Blockierter Speicher → ID lebt nur in dieser Sitzung.
  }
}

/** Liest die Installations-ID oder erzeugt/persistiert eine neue. */
export function getOrCreateInstallId(): string {
  try {
    const stored = storage()?.getItem(INSTALL_ID_STORAGE_KEY) ?? null;
    if (stored !== null && INSTALL_ID_PATTERN.test(stored)) {
      memoryInstallId = stored;
      return stored;
    }
  } catch {
    // Lesen blockiert → Fallback unten.
  }
  if (memoryInstallId !== null) return memoryInstallId;
  const id = newInstallId();
  persist(id);
  return id;
}

/** Erzwingt eine neue Installations-ID (nach E2EE-Reset/Logout). */
export function resetInstallId(): string {
  const id = newInstallId();
  persist(id);
  return id;
}
