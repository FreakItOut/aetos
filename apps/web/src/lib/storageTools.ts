/** Lokale Datenwerkzeuge für Einstellungen → Daten. */

export interface StorageEstimateMB {
  usageMB: number;
  quotaMB: number;
}

/**
 * Service-Worker-/Cache-API leeren. Tauri/ältere Browser haben kein `caches`;
 * dann ist die Aktion ein No-op (Reload macht die UI trotzdem).
 */
export async function clearAppCaches(): Promise<number> {
  if (typeof caches === 'undefined') return 0;
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((key) => caches.delete(key)));
    return keys.length;
  } catch {
    return 0;
  }
}

/** Speicherbelegung in MB; `null` = API nicht verfügbar. */
export async function readStorageEstimateMB(): Promise<StorageEstimateMB | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate === undefined) return null;
    const usage = estimate.usage;
    const quota = estimate.quota;
    if (typeof usage !== 'number' || typeof quota !== 'number') return null;
    return {
      usageMB: usage / (1024 * 1024),
      quotaMB: quota / (1024 * 1024),
    };
  } catch {
    return null;
  }
}

export function formatMB(value: number, locale = 'de-DE'): string {
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)} MB`;
}
