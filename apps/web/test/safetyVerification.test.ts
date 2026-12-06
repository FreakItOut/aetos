// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAFETY_VERIFIED_STORAGE_NAMESPACE,
  clearAllSafetyConfirmations,
  clearSafetyConfirmation,
  readSafetyConfirmation,
  resolveContactSafetyConfirmation,
  resolveSafetyConfirmation,
  safetyFingerprintKey,
  saveSafetyConfirmation,
} from '../src/chat/safetyVerification';

const CONTACT = '11111111-1111-4111-8111-111111111111';
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-06T12:00:00.000Z');
const OWN = 'aaaaaaaaaaaaaaaa';
const PEER = 'bbbbbbbbbbbbbbbb';
const NEW_PEER = 'cccccccccccccccc';

const pair = safetyFingerprintKey(OWN, PEER);
const newPair = safetyFingerprintKey(OWN, NEW_PEER);

beforeEach(() => {
  localStorage.clear();
  clearAllSafetyConfirmations();
});

describe('Safety-Number-Bestätigung (persistent)', () => {
  it('ist sortiert und damit richtungsunabhängig', () => {
    expect(safetyFingerprintKey(PEER, OWN)).toBe(safetyFingerprintKey(OWN, PEER));
  });

  it('speichert Bestätigung und liest sie wieder (überlebt "Neustart")', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);

    expect(readSafetyConfirmation(CONTACT, pair)?.confirmedAt).toBe(NOW.toISOString());
    expect(resolveSafetyConfirmation(CONTACT, pair)).toEqual({
      state: 'confirmed',
      confirmedAt: NOW.toISOString(),
    });
  });

  it('persistiert wirklich in localStorage', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);
    const raw = localStorage.getItem(SAFETY_VERIFIED_STORAGE_NAMESPACE);
    expect(raw).not.toBeNull();
    expect(raw).toContain(pair);
  });

  it('unbekannter Kontakt → unconfirmed', () => {
    expect(resolveSafetyConfirmation(CONTACT, pair)).toEqual({ state: 'unconfirmed' });
  });

  it('geändertes Fingerprint-Paar setzt die Bestätigung zurück', () => {
    saveSafetyConfirmation(CONTACT, pair, new Date(NOW.getTime() - 5 * DAY));
    const state = resolveSafetyConfirmation(CONTACT, newPair);
    expect(state.state).toBe('reset');
    if (state.state === 'reset') {
      expect(state.previousConfirmedAt).toBe(new Date(NOW.getTime() - 5 * DAY).toISOString());
    }
  });

  it('zurück zum alten Paar ist die alte Bestätigung wieder gültig', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);
    expect(resolveSafetyConfirmation(CONTACT, newPair).state).toBe('reset');
    expect(resolveSafetyConfirmation(CONTACT, pair).state).toBe('confirmed');
  });

  it('ohne Fingerprint-Paar keine Aussage (weder bestätigt noch zurückgesetzt)', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);
    expect(resolveSafetyConfirmation(CONTACT, null)).toEqual({ state: 'unconfirmed' });
  });

  it('clearSafetyConfirmation löscht gezielt ein Paar, optional alle', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);
    saveSafetyConfirmation(CONTACT, newPair, NOW);

    clearSafetyConfirmation(CONTACT, pair);
    expect(resolveSafetyConfirmation(CONTACT, pair).state).toBe('reset');
    expect(resolveSafetyConfirmation(CONTACT, newPair).state).toBe('confirmed');

    clearSafetyConfirmation(CONTACT);
    expect(resolveSafetyConfirmation(CONTACT, newPair).state).toBe('unconfirmed');
  });

  it('Kontakt-Zustand bestätigt nur, wenn alle aktuellen Geräte-Paare passen', () => {
    saveSafetyConfirmation(CONTACT, pair, NOW);
    expect(resolveContactSafetyConfirmation(CONTACT, [pair]).state).toBe('confirmed');

    // Zweites Peer-Gerät ohne Bestätigung → Kontakt nicht vollständig bestätigt.
    expect(resolveContactSafetyConfirmation(CONTACT, [pair, newPair]).state).toBe('reset');

    // Unbekannt, welche Geräte aktuell aktiv sind → ehrlich unbestätigt.
    expect(resolveContactSafetyConfirmation(CONTACT, []).state).toBe('unconfirmed');
  });

  it('korrupte Einträge werden ignoriert', () => {
    localStorage.setItem(SAFETY_VERIFIED_STORAGE_NAMESPACE, '{nicht json}');
    expect(resolveSafetyConfirmation(CONTACT, pair)).toEqual({ state: 'unconfirmed' });
  });
});
