/**
 * Minimale Key-Value-Abstraktion für den lokalen E2EE-Schlüsselspeicher.
 * Implementierungen: In-Memory (Tests), IndexedDB (Browser/Tauri-WebView).
 */
export interface KeyValueStore {
  get(key: string): Promise<Uint8Array | null>;
  set(key: string, value: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
  /** Alle Schlüssel, optional nur mit diesem Präfix. */
  keys(prefix?: string): Promise<string[]>;
  clear(): Promise<void>;
}
