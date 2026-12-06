// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_MARKER_ENTRIES,
  baselineSeqFor,
  clearAllUnreadMarkers,
  clearUnreadMarker,
  newSinceCount,
  readUnreadMarkers,
  resetUnreadMarkerCache,
  setUnreadMarker,
  unreadMarkerFor,
} from '../src/lib/unreadMarkers';

beforeEach(() => {
  localStorage.clear();
  resetUnreadMarkerCache();
});

afterEach(() => {
  localStorage.clear();
  resetUnreadMarkerCache();
});

describe('Ungelesen-Marker „ab hier neu"', () => {
  it('setzt und liest den Marker dauerhaft (Reload)', () => {
    setUnreadMarker('c1', 42);
    expect(unreadMarkerFor('c1')?.seq).toBe(42);

    resetUnreadMarkerCache();
    expect(readUnreadMarkers()['c1']?.seq).toBe(42);
  });

  it('verschiebt den Marker nur nach vorne', () => {
    setUnreadMarker('c1', 10);
    setUnreadMarker('c1', 5);
    expect(unreadMarkerFor('c1')?.seq).toBe(10);
    setUnreadMarker('c1', 20);
    expect(unreadMarkerFor('c1')?.seq).toBe(20);
  });

  it('hält Chats getrennt', () => {
    setUnreadMarker('c1', 1);
    setUnreadMarker('c2', 2);
    expect(unreadMarkerFor('c1')?.seq).toBe(1);
    expect(unreadMarkerFor('c2')?.seq).toBe(2);
  });

  it('zählt neue Nachrichten nach dem Marker', () => {
    setUnreadMarker('c1', 10);
    expect(newSinceCount('c1', [8, 10, 11, 12])).toBe(2);
    expect(newSinceCount('c1', [1, 2, 3])).toBe(0);
    // Ohne Marker: nichts als „neu seit" markieren.
    expect(newSinceCount('c2', [1, 2])).toBe(0);
  });

  it('löscht einen Marker oder alle', () => {
    setUnreadMarker('c1', 5);
    setUnreadMarker('c2', 6);
    clearUnreadMarker('c1');
    expect(unreadMarkerFor('c1')).toBeUndefined();
    expect(unreadMarkerFor('c2')?.seq).toBe(6);

    expect(clearAllUnreadMarkers()).toBe(1);
    expect(readUnreadMarkers()).toEqual({});
  });

  it('überlebt defektes JSON', () => {
    localStorage.setItem('nexus.unreadMarker', '{kaputt');
    expect(readUnreadMarkers()).toEqual({});
  });

  it('begrenzt die Anzahl gespeicherter Chats', () => {
    for (let index = 0; index < MAX_MARKER_ENTRIES + 20; index += 1) {
      setUnreadMarker(`c${index}`, index, new Date(2026, 0, 1, 0, 0, index));
    }
    const markers = readUnreadMarkers();
    expect(Object.keys(markers)).toHaveLength(MAX_MARKER_ENTRIES);
    // Der jüngste Eintrag bleibt erhalten.
    expect(markers[`c${MAX_MARKER_ENTRIES + 19}`]).toBeDefined();
  });

  it('berechnet die Baseline aus dem sichtbaren Verlauf (ohne lokale)', () => {
    expect(baselineSeqFor([])).toBeNull();
    expect(
      baselineSeqFor([
        { seq: 3 },
        { seq: Number.MAX_SAFE_INTEGER, local: true },
        { seq: 7 },
        { seq: 5 },
      ]),
    ).toBe(7);
  });
});
