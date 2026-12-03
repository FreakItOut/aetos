// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as installModule from '../src/lib/install';

const STORAGE_KEY = 'nexus.device.install';
const PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

async function load(): Promise<typeof installModule> {
  vi.resetModules();
  return import('../src/lib/install');
}

beforeEach(() => {
  localStorage.clear();
});

describe('getOrCreateInstallId', () => {
  it('erzeugt eine gültige ID, persistiert sie und verwendet sie wieder', async () => {
    const { getOrCreateInstallId } = await load();
    const first = getOrCreateInstallId();
    expect(first).toMatch(PATTERN);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(first);
    expect(getOrCreateInstallId()).toBe(first);
  });

  it('ersetzt einen ungültigen gespeicherten Wert', async () => {
    localStorage.setItem(STORAGE_KEY, 'bad value!');
    const { getOrCreateInstallId } = await load();
    const id = getOrCreateInstallId();
    expect(id).toMatch(PATTERN);
    expect(id).not.toBe('bad value!');
    expect(localStorage.getItem(STORAGE_KEY)).toBe(id);
  });

  it('fällt bei blockiertem localStorage auf eine In-Memory-ID zurück', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { getOrCreateInstallId } = await load();
    const first = getOrCreateInstallId();
    expect(first).toMatch(PATTERN);
    expect(getOrCreateInstallId()).toBe(first);
    getItem.mockRestore();
    setItem.mockRestore();
  });
});

describe('resetInstallId', () => {
  it('liefert eine neue, persistierte ID', async () => {
    const { getOrCreateInstallId, resetInstallId } = await load();
    const before = getOrCreateInstallId();
    const after = resetInstallId();
    expect(after).toMatch(PATTERN);
    expect(after).not.toBe(before);
    expect(localStorage.getItem(STORAGE_KEY)).toBe(after);
    expect(getOrCreateInstallId()).toBe(after);
  });
});
