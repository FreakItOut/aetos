/**
 * Tests für das lokale Fehlerprotokoll (`lib/errorBuffer.ts`).
 *
 * Schwerpunkte: Ringpuffer-Grenze, Opt-out (Default an), Defensivität gegen
 * Storage-Fehler/korruptes JSON, URL-Sanitisierung (keine Tokens im Bundle)
 * und die Listener-Verdrahtung für `error`/`unhandledrejection`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ERROR_BUFFER_STORAGE_KEY,
  ERROR_BUNDLE_FORMAT,
  ERROR_RECORDING_KEY,
  MAX_ERROR_ENTRIES,
  clearErrorEntries,
  exportErrorBundle,
  exportErrorBundleJson,
  installErrorBuffer,
  isErrorRecordingEnabled,
  listErrorEntries,
  recordError,
  resetErrorBufferForTests,
  sanitizeUrl,
  setErrorRecordingEnabled,
  type ErrorBufferStorage,
  type ErrorBufferWindow,
} from '../src/lib/errorBuffer';

/** Kleiner, deterministischer Storage-Stub (kein jsdom nötig). */
function memoryStorage(): ErrorBufferStorage & { dump: Map<string, string> } {
  const dump = new Map<string, string>();
  return {
    dump,
    getItem: (key) => dump.get(key) ?? null,
    setItem: (key, value) => {
      dump.set(key, value);
    },
    removeItem: (key) => {
      dump.delete(key);
    },
  };
}

beforeEach(() => {
  resetErrorBufferForTests();
});

describe('Ringpuffer', () => {
  it('behält höchstens MAX_ERROR_ENTRIES und verwirft die ältesten', () => {
    const store = memoryStorage();
    for (let index = 0; index < MAX_ERROR_ENTRIES + 25; index += 1) {
      recordError({ kind: 'error', message: `Fehler ${index}` }, store);
    }

    const entries = listErrorEntries(store);
    expect(entries).toHaveLength(MAX_ERROR_ENTRIES);
    // Der letzte Eintrag ist der jüngste, der erste ist „25" (0–24 verworfen).
    expect(entries[0]?.message).toBe('Fehler 25');
    expect(entries.at(-1)?.message).toBe(`Fehler ${MAX_ERROR_ENTRIES + 24}`);
  });

  it('kürzt überlange Meldungen und Stacks', () => {
    const store = memoryStorage();
    recordError(
      {
        kind: 'error',
        message: 'x'.repeat(5000),
        stack: 'y'.repeat(50_000),
      },
      store,
    );

    const [entry] = listErrorEntries(store);
    expect(entry).toBeDefined();
    expect(entry!.message.length).toBeLessThanOrEqual(801);
    expect(entry!.stack!.length).toBeLessThanOrEqual(2001);
  });

  it('Einträge sind nach ID aufsteigend sortiert (älteste zuerst)', () => {
    const store = memoryStorage();
    recordError({ kind: 'error', message: 'eins' }, store);
    recordError({ kind: 'unhandledrejection', message: 'zwei' }, store);

    const entries = listErrorEntries(store);
    expect(entries.map((entry) => entry.message)).toEqual(['eins', 'zwei']);
    expect(entries[0]!.id).toBeLessThan(entries[1]!.id);
  });

  it('leeres/korruptes JSON im Storage wird defensiv ignoriert', () => {
    const store = memoryStorage();
    store.setItem(ERROR_BUFFER_STORAGE_KEY, '{kaputt');
    expect(listErrorEntries(store)).toEqual([]);

    store.setItem(ERROR_BUFFER_STORAGE_KEY, JSON.stringify({ not: 'an array' }));
    expect(listErrorEntries(store)).toEqual([]);

    // Fremde Objekte in einem Array werden herausgefiltert.
    store.setItem(
      ERROR_BUFFER_STORAGE_KEY,
      JSON.stringify([
        { id: 'nein' },
        { id: 1, at: 'x', kind: 'error', message: 'ok', route: '/' },
      ]),
    );
    expect(listErrorEntries(store).map((entry) => entry.message)).toEqual(['ok']);
  });
});

describe('Aufzeichnung an/aus (Default an)', () => {
  it('ist standardmäßig aktiv (Opt-out)', () => {
    const store = memoryStorage();
    expect(isErrorRecordingEnabled(store)).toBe(true);
  });

  it('Opt-out verhindert neue Einträge und löscht den Puffer', () => {
    const store = memoryStorage();
    recordError({ kind: 'error', message: 'vorher' }, store);
    expect(listErrorEntries(store)).toHaveLength(1);

    setErrorRecordingEnabled(false, store);
    expect(isErrorRecordingEnabled(store)).toBe(false);
    expect(store.getItem(ERROR_RECORDING_KEY)).toBe('false');
    expect(listErrorEntries(store)).toEqual([]);

    recordError({ kind: 'error', message: 'ignoriert' }, store);
    expect(listErrorEntries(store)).toEqual([]);
  });

  it('erneutes Aktivieren entfernt das Opt-out-Flag', () => {
    const store = memoryStorage();
    setErrorRecordingEnabled(false, store);
    setErrorRecordingEnabled(true, store);

    expect(store.getItem(ERROR_RECORDING_KEY)).toBeNull();
    expect(isErrorRecordingEnabled(store)).toBe(true);
    recordError({ kind: 'error', message: 'wieder da' }, store);
    expect(listErrorEntries(store)).toHaveLength(1);
  });

  it('funktioniert ohne Storage (privater Modus) im Speicher', () => {
    expect(isErrorRecordingEnabled(null)).toBe(true);
    recordError({ kind: 'error', message: 'memory' }, null);
    expect(listErrorEntries(null).map((entry) => entry.message)).toEqual(['memory']);

    setErrorRecordingEnabled(false, null);
    expect(isErrorRecordingEnabled(null)).toBe(false);
    recordError({ kind: 'error', message: 'ignoriert' }, null);
    expect(listErrorEntries(null)).toEqual([]);
  });
});

describe('Export als Support-Bundle', () => {
  it('hat Format, Version, Zeitstempel und alle Einträge', () => {
    const store = memoryStorage();
    recordError({ kind: 'error', message: 'boom', stack: 'at x', source: 'https://a/b.js' }, store);

    const bundle = exportErrorBundle(store, '9.9.9');
    expect(bundle.format).toBe(ERROR_BUNDLE_FORMAT);
    expect(bundle.version).toBe(1);
    expect(bundle.count).toBe(1);
    expect(bundle.recording).toBe(true);
    expect(Number.isNaN(Date.parse(bundle.exportedAt))).toBe(false);
    expect(bundle.entries[0]?.appVersion).toBe('9.9.9');
  });

  it('JSON-Export ist parsebar und enthält keine Query-Parameter', () => {
    const store = memoryStorage();
    recordError(
      {
        kind: 'error',
        message: 'kaputt',
        source: 'https://app.example.com/assets/app.js?token=secret#fragment',
      },
      store,
    );

    const json = exportErrorBundleJson(store);
    expect(json).not.toContain('secret');
    expect(json).not.toContain('token=');
    const parsed = JSON.parse(json) as { format: string; entries: Array<{ source: string }> };
    expect(parsed.format).toBe(ERROR_BUNDLE_FORMAT);
    expect(parsed.entries[0]?.source).toBe('https://app.example.com/assets/app.js');
  });

  it('leeres Protokoll exportiert count 0', () => {
    const bundle = exportErrorBundle(memoryStorage());
    expect(bundle.count).toBe(0);
    expect(bundle.entries).toEqual([]);
  });

  it('clearErrorEntries leert den Puffer', () => {
    const store = memoryStorage();
    recordError({ kind: 'error', message: 'weg damit' }, store);
    clearErrorEntries(store);
    expect(listErrorEntries(store)).toEqual([]);
  });
});

describe('sanitizeUrl', () => {
  it('entfernt Query und Fragment, behält Origin + Pfad', () => {
    expect(sanitizeUrl('https://chat.example/a/b.js?v=1#x')).toBe('https://chat.example/a/b.js');
  });

  it('relative Pfade werden gegen die aktuelle Origin aufgelöst', () => {
    expect(sanitizeUrl('/assets/x.js?y=1')).toMatch(/\/assets\/x\.js$/);
  });

  it('null/leer bleibt null, Unparsebares wird gegen die Basis aufgelöst', () => {
    expect(sanitizeUrl(null)).toBeNull();
    expect(sanitizeUrl('')).toBeNull();
    // „eval" hat keine Origin: es bleibt ein reiner Pfad ohne Query/Anhang.
    expect(sanitizeUrl('eval')).toMatch(/(^|\/)eval$/);
    expect(sanitizeUrl('a.js?secret=1')).not.toContain('secret');
  });
});

describe('installErrorBuffer', () => {
  function fakeWindow(): ErrorBufferWindow & {
    emit: (type: string, payload: unknown) => void;
    listeners: Map<string, Set<(event: unknown) => void>>;
  } {
    const listeners = new Map<string, Set<(event: unknown) => void>>();
    return {
      listeners,
      addEventListener: (type, listener) => {
        const set = listeners.get(type) ?? new Set();
        set.add(listener);
        listeners.set(type, set);
      },
      removeEventListener: (type, listener) => {
        listeners.get(type)?.delete(listener);
      },
      emit: (type, payload) => {
        for (const listener of listeners.get(type) ?? []) listener(payload);
      },
    };
  }

  it('zeichnet window.onerror und unhandledrejection auf', () => {
    const store = memoryStorage();
    const target = fakeWindow();
    const dispose = installErrorBuffer(target, store);

    target.emit('error', {
      error: new Error('Skriptfehler'),
      filename: 'https://app.example.com/assets/app.js?token=geheim',
    });
    target.emit('unhandledrejection', { reason: 'Promise kaputt' });

    const entries = listErrorEntries(store);
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe('error');
    expect(entries[0]?.message).toBe('Skriptfehler');
    expect(entries[0]?.source).toBe('https://app.example.com/assets/app.js');
    expect(entries[1]?.kind).toBe('unhandledrejection');
    expect(entries[1]?.message).toBe('Promise kaputt');

    dispose();
    target.emit('error', { error: new Error('nach dispose') });
    expect(listErrorEntries(store)).toHaveLength(2);
  });

  it('kommt mit defensiven/leeren Events zurecht', () => {
    const store = memoryStorage();
    const target = fakeWindow();
    const dispose = installErrorBuffer(target, store);

    target.emit('error', {});
    target.emit('unhandledrejection', {});
    expect(listErrorEntries(store)).toHaveLength(2);
    expect(listErrorEntries(store).every((entry) => entry.message.length > 0)).toBe(true);

    dispose();
  });

  it('registriert bei deaktivierter Aufzeichnung Listener, speichert aber nichts', () => {
    const store = memoryStorage();
    setErrorRecordingEnabled(false, store);
    const target = fakeWindow();
    const dispose = installErrorBuffer(target, store);

    target.emit('error', { error: new Error('egal') });
    expect(listErrorEntries(store)).toEqual([]);

    dispose();
  });

  it('die zurückgegebene Funktion entfernt beide Listener', () => {
    const target = fakeWindow();
    const dispose = installErrorBuffer(target, memoryStorage());
    expect(target.listeners.get('error')?.size).toBe(1);
    expect(target.listeners.get('unhandledrejection')?.size).toBe(1);

    dispose();
    expect(target.listeners.get('error')?.size).toBe(0);
    expect(target.listeners.get('unhandledrejection')?.size).toBe(0);
  });
});

describe('Storage-Ausfall', () => {
  it('ein werfender Storage bricht die Aufzeichnung nicht ab', () => {
    const throwing: ErrorBufferStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };

    expect(() => recordError({ kind: 'error', message: 'trotzdem' }, throwing)).not.toThrow();
    // Fallback: der In-Memory-Puffer hält den Eintrag.
    expect(listErrorEntries(null).map((entry) => entry.message)).toContain('trotzdem');
  });

  it('setErrorRecordingEnabled schluckt Storage-Fehler', () => {
    const throwing: ErrorBufferStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    const spy = vi.fn();
    expect(() => {
      setErrorRecordingEnabled(false, throwing);
      spy();
    }).not.toThrow();
    expect(spy).toHaveBeenCalledOnce();
  });
});
