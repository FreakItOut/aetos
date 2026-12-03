import { utf8Decode, utf8Encode } from '../base64url';
import { CryptoError, fail } from '../errors';
import {
  identityFromState,
  identityToState,
  prekeysFromState,
  prekeysToState,
} from '../serialization';
import type {
  IdentityKeyPair,
  OneTimePrekeyPair,
  RatchetState,
  SenderKeyStateSnapshot,
  SignedPrekeyPair,
} from '../types';
import { EncryptedStore } from './encrypted-store';
import { MAX_KEY_BACKUP_BYTES } from './key-backup';
import type { KeyValueStore } from './types';

/** Obergrenzen für einen Backup-Import (Schutz vor Speicher-/Zeit-Angriffen). */
export const MAX_KEY_BACKUP_ENTRIES = 20_000;

/**
 * Typisierter, verschlüsselter E2EE-Schlüsselspeicher.
 *
 * Ablage (alles per AES-GCM verschlüsselt, Schlüsselnamen im Klartext):
 *   identity/main
 *   prekeys/main
 *   session/<peerId>
 *   senderkey/<groupId>/<epoch>
 *   meta/<name>
 */
export class NexusKeyStore {
  static async create(options: {
    backend: KeyValueStore;
    masterKey: Uint8Array;
  }): Promise<NexusKeyStore> {
    const encrypted = await EncryptedStore.create(options.backend, options.masterKey);
    return new NexusKeyStore(encrypted);
  }

  readonly #store: EncryptedStore;

  private constructor(store: EncryptedStore) {
    this.#store = store;
  }

  // ── Identität ──────────────────────────────────────────────────────────

  async loadIdentity(): Promise<IdentityKeyPair | null> {
    const state = await this.#readJson('identity/main');
    return state === null ? null : identityFromState(state);
  }

  async saveIdentity(identity: IdentityKeyPair): Promise<void> {
    await this.#writeJson('identity/main', identityToState(identity));
  }

  // ── Prekeys ────────────────────────────────────────────────────────────

  async loadPrekeys(): Promise<{
    signedPrekey: SignedPrekeyPair;
    oneTimePrekeys: OneTimePrekeyPair[];
  } | null> {
    const state = await this.#readJson('prekeys/main');
    return state === null ? null : prekeysFromState(state);
  }

  async savePrekeys(input: {
    signedPrekey: SignedPrekeyPair;
    oneTimePrekeys: OneTimePrekeyPair[];
  }): Promise<void> {
    await this.#writeJson('prekeys/main', prekeysToState(input));
  }

  // ── Double-Ratchet-Sessions ────────────────────────────────────────────

  async loadSession(peerId: string): Promise<RatchetState | null> {
    const state = await this.#readJson(`session/${peerId}`);
    return state === null ? null : (state as RatchetState);
  }

  async saveSession(peerId: string, state: RatchetState): Promise<void> {
    await this.#writeJson(`session/${peerId}`, state);
  }

  async deleteSession(peerId: string): Promise<void> {
    await this.#store.delete(`session/${peerId}`);
  }

  async listSessionPeerIds(): Promise<string[]> {
    const keys = await this.#store.keys('session/');
    return keys.map((key) => key.slice('session/'.length));
  }

  // ── Sender Keys (Gruppen) ──────────────────────────────────────────────

  async loadSenderKey(groupId: string, epoch: number): Promise<SenderKeyStateSnapshot | null> {
    const state = await this.#readJson(senderKeyPath(groupId, epoch));
    return state === null ? null : (state as SenderKeyStateSnapshot);
  }

  async saveSenderKey(
    groupId: string,
    epoch: number,
    state: SenderKeyStateSnapshot,
  ): Promise<void> {
    await this.#writeJson(senderKeyPath(groupId, epoch), state);
  }

  async listSenderKeyEpochs(groupId: string): Promise<number[]> {
    const keys = await this.#store.keys(`senderkey/${groupId}/`);
    return keys
      .map((key) => Number.parseInt(key.slice(`senderkey/${groupId}/`.length), 10))
      .filter((epoch) => Number.isSafeInteger(epoch) && epoch >= 0)
      .sort((a, b) => a - b);
  }

  // ── Meta ───────────────────────────────────────────────────────────────

  async readMeta<T>(name: string): Promise<T | null> {
    return (await this.#readJson(`meta/${name}`)) as T | null;
  }

  async writeMeta(name: string, value: unknown): Promise<void> {
    await this.#writeJson(`meta/${name}`, value);
  }

  // ── Generische, verschlüsselte JSON-Einträge ──────────────────────────
  // Für SDK-Caches (z. B. entschlüsselte Payloads unter `plaintext/<id>`),
  // die weder Session- noch Sender-Key-Format haben.

  async readEntry<T = unknown>(key: string): Promise<T | null> {
    return (await this.#readJson(assertEntryKey(key))) as T | null;
  }

  async writeEntry(key: string, value: unknown): Promise<void> {
    await this.#writeJson(assertEntryKey(key), value);
  }

  async deleteEntry(key: string): Promise<void> {
    await this.#store.delete(assertEntryKey(key));
  }

  /** Alle gespeicherten Schlüssel mit diesem Präfix (für Pruning). */
  async listEntryKeys(prefix = ''): Promise<string[]> {
    return this.#store.keys(prefix);
  }

  // ── Backup-Export/-Import (Geräte-Umzug) ──────────────────────────────

  /**
   * Liest alle Einträge unter den angegebenen Präfixen als JSON-Werte. Die
   * Auswahl der erlaubten Präfixe (Whitelist) liegt beim Aufrufer (SDK).
   */
  async exportEntries(prefixes: readonly string[]): Promise<Record<string, unknown>> {
    const entries: Record<string, unknown> = {};
    const seen = new Set<string>();
    for (const prefix of prefixes) {
      if (typeof prefix !== 'string' || prefix.length === 0 || prefix.length > 512) {
        fail('invalid_message', 'Ungültiges Export-Präfix.');
      }
      for (const key of await this.#store.keys(prefix)) {
        if (seen.has(key)) continue;
        seen.add(key);
        entries[key] = await this.#readJson(key);
      }
    }
    return entries;
  }

  /**
   * Importiert Einträge (Lücken füllen): ohne `overwrite` bleiben vorhandene
   * Einträge unangetastet (Ratchet-State darf nicht zurückgesetzt werden).
   */
  async importEntries(
    entries: Record<string, unknown>,
    options: { overwrite?: boolean } = {},
  ): Promise<{ imported: number; skipped: number }> {
    const overwrite = options.overwrite === true;
    const pairs = Object.entries(entries);
    if (pairs.length > MAX_KEY_BACKUP_ENTRIES) {
      fail(
        'invalid_message',
        `Key-Backup enthält zu viele Einträge (max. ${MAX_KEY_BACKUP_ENTRIES}).`,
      );
    }

    let serialized: string;
    try {
      for (const [key, value] of pairs) {
        assertEntryKey(key);
        if (value === undefined || JSON.stringify(value) === undefined) {
          fail('invalid_message', `Eintrag "${key}" ist nicht serialisierbar.`);
        }
      }
      serialized = JSON.stringify(entries);
    } catch (error) {
      if (error instanceof CryptoError) throw error;
      fail('invalid_message', 'Key-Backup-Einträge sind nicht serialisierbar.');
    }
    if (utf8Encode(serialized).length > MAX_KEY_BACKUP_BYTES) {
      fail('invalid_message', 'Key-Backup ist zu groß (max. 64 MiB).');
    }

    let imported = 0;
    let skipped = 0;
    for (const [key, value] of pairs) {
      if (!overwrite) {
        const existing = await this.#store.get(key);
        if (existing !== null) {
          skipped += 1;
          continue;
        }
      }
      await this.#writeJson(key, value);
      imported += 1;
    }
    return { imported, skipped };
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #readJson(key: string): Promise<unknown | null> {
    const bytes = await this.#store.get(key);
    if (!bytes) return null;
    try {
      return JSON.parse(utf8Decode(bytes));
    } catch {
      return fail('state_error', 'Gespeicherter Eintrag ist kein gültiges JSON.');
    }
  }

  async #writeJson(key: string, value: unknown): Promise<void> {
    await this.#store.set(key, utf8Encode(JSON.stringify(value)));
  }
}

function senderKeyPath(groupId: string, epoch: number): string {
  if (groupId.includes('/')) {
    fail('invalid_message', 'groupId darf kein "/" enthalten.');
  }
  return `senderkey/${groupId}/${epoch}`;
}

function assertEntryKey(key: string): string {
  if (key.length === 0 || key.length > 512 || key.endsWith('/')) {
    fail('invalid_message', 'Ungültiger Store-Schlüssel.');
  }
  return key;
}
