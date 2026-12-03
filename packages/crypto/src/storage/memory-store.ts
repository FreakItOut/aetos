import type { KeyValueStore } from './types';

/** In-Memory-Store (Tests, temporäre Sessions). Defensiv kopierend. */
export class MemoryStore implements KeyValueStore {
  readonly #map = new Map<string, Uint8Array>();

  async get(key: string): Promise<Uint8Array | null> {
    const value = this.#map.get(key);
    return value ? copy(value) : null;
  }

  async set(key: string, value: Uint8Array): Promise<void> {
    this.#map.set(key, copy(value));
  }

  async delete(key: string): Promise<void> {
    this.#map.delete(key);
  }

  async keys(prefix = ''): Promise<string[]> {
    return [...this.#map.keys()].filter((key) => key.startsWith(prefix)).sort();
  }

  async clear(): Promise<void> {
    this.#map.clear();
  }
}

function copy(value: Uint8Array): Uint8Array {
  const out = new Uint8Array(value.length);
  out.set(value);
  return out;
}
