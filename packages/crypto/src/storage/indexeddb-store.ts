import { fail } from '../errors';
import type { KeyValueStore } from './types';

/**
 * IndexedDB-Backend für den Browser/Tauri-WebView.
 * Werte werden als Uint8Array gespeichert (structured clone); die
 * Verschlüsselung übernimmt EncryptedStore.
 */
export class IndexedDbStore implements KeyValueStore {
  static async open(options: {
    dbName?: string;
    storeName?: string;
  } = {}): Promise<IndexedDbStore> {
    const dbName = options.dbName ?? 'nexus-e2ee';
    const storeName = options.storeName ?? 'kv';
    if (typeof indexedDB === 'undefined') {
      fail('state_error', 'IndexedDB ist in dieser Umgebung nicht verfügbar.');
    }
    const db = await openDatabase(dbName, storeName);
    return new IndexedDbStore(db, storeName);
  }

  readonly #db: IDBDatabase;
  readonly #storeName: string;

  private constructor(db: IDBDatabase, storeName: string) {
    this.#db = db;
    this.#storeName = storeName;
  }

  async get(key: string): Promise<Uint8Array | null> {
    const tx = this.#db.transaction(this.#storeName, 'readonly');
    const request = tx.objectStore(this.#storeName).get(key);
    const value: unknown = await requestToPromise(request);
    await transactionDone(tx);
    if (value === undefined) return null;
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    fail('state_error', 'Unerwarteter Datentyp im Key-Store.');
  }

  async set(key: string, value: Uint8Array): Promise<void> {
    const tx = this.#db.transaction(this.#storeName, 'readwrite');
    tx.objectStore(this.#storeName).put(value, key);
    await transactionDone(tx);
  }

  async delete(key: string): Promise<void> {
    const tx = this.#db.transaction(this.#storeName, 'readwrite');
    tx.objectStore(this.#storeName).delete(key);
    await transactionDone(tx);
  }

  async keys(prefix = ''): Promise<string[]> {
    const tx = this.#db.transaction(this.#storeName, 'readonly');
    const request = tx.objectStore(this.#storeName).getAllKeys();
    const raw = await requestToPromise<IDBValidKey[]>(request);
    await transactionDone(tx);
    return raw
      .filter((key): key is string => typeof key === 'string')
      .filter((key) => key.startsWith(prefix))
      .sort();
  }

  async clear(): Promise<void> {
    const tx = this.#db.transaction(this.#storeName, 'readwrite');
    tx.objectStore(this.#storeName).clear();
    await transactionDone(tx);
  }

  close(): void {
    this.#db.close();
  }
}

function openDatabase(dbName: string, storeName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(storeName)) {
        db.createObjectStore(storeName);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB open fehlgeschlagen.'));
    request.onblocked = () => reject(new Error('IndexedDB ist blockiert (anderer Tab?).'));
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB-Request fehlgeschlagen.'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB-Transaktion fehlgeschlagen.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB-Transaktion abgebrochen.'));
  });
}
