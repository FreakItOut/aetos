// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  SAFETY_QR_PREFIX,
  buildSafetyQr,
  compareSafetyQr,
  compareSafetyText,
  formatSafetyNumber,
  isSafetyNumber,
  normalizeSafetyNumber,
  parseSafetyQr,
} from '../src/chat/safetyQr';

/** Deterministische 60-stellige Nummer (wie computeSafetyNumber sie liefert). */
const NUMBER = '123456789012345678901234567890123456789012345678901234567890';
const OTHER_NUMBER = '999999999999999999999999999999999999999999999999999999999999';
const OWN_FP = 'abcdef0123456789';
const PEER_FP = '0123456789abcdef';

beforeEach(() => {
  localStorage.clear();
});

describe('Safety-Number-Formatierung', () => {
  it('formatiert 60 Ziffern in 12 Gruppen á 5', () => {
    expect(formatSafetyNumber(NUMBER)).toBe(
      '12345 67890 12345 67890 12345 67890 12345 67890 12345 67890 12345 67890',
    );
  });

  it('normalisiert Leerraum, Punkte und Bindestriche', () => {
    expect(normalizeSafetyNumber('12345-67890 123.45')).toBe('123456789012345');
    expect(formatSafetyNumber('12345-67890')).toBe('1234567890');
  });

  it('erkennt gültige 60-stellige Nummern', () => {
    expect(isSafetyNumber(NUMBER)).toBe(true);
    expect(isSafetyNumber(formatSafetyNumber(NUMBER))).toBe(true);
    expect(isSafetyNumber('12345')).toBe(false);
    expect(isSafetyNumber('a'.repeat(60))).toBe(false);
  });
});

describe('Safety-QR: Roundtrip', () => {
  it('baut und parst einen QR unverändert', () => {
    const text = buildSafetyQr({ generatorFingerprint: PEER_FP, number: NUMBER });
    expect(text.startsWith(SAFETY_QR_PREFIX)).toBe(true);

    const parsed = parseSafetyQr(text);
    expect(parsed).toEqual({
      version: 1,
      generatorFingerprint: PEER_FP,
      number: NUMBER,
    });
  });

  it('akzeptiert formatierte Nummern (mit Leerzeichen) beim Bauen', () => {
    const text = buildSafetyQr({
      generatorFingerprint: PEER_FP,
      number: formatSafetyNumber(NUMBER),
    });
    expect(parseSafetyQr(text)?.number).toBe(NUMBER);
  });

  it('lehnt fremde Formate ab', () => {
    expect(parseSafetyQr('nexus-transfer:foo:bar')).toBeNull();
    expect(parseSafetyQr('12345')).toBeNull();
    expect(parseSafetyQr(`${SAFETY_QR_PREFIX}zzz:${NUMBER}`)).toBeNull();
    expect(parseSafetyQr(`${SAFETY_QR_PREFIX}${PEER_FP}:123`)).toBeNull();
  });

  it('wirft beim Bauen mit ungültiger Nummer', () => {
    expect(() => buildSafetyQr({ generatorFingerprint: PEER_FP, number: '123' })).toThrow();
    expect(() => buildSafetyQr({ generatorFingerprint: 'nope', number: NUMBER })).toThrow();
  });
});

describe('Safety-QR: Vergleich mit der eigenen Nummer', () => {
  it('gleiche Nummer und gleicher Peer-Fingerprint → match', () => {
    const payload = parseSafetyQr(
      buildSafetyQr({ generatorFingerprint: PEER_FP, number: NUMBER }),
    );
    expect(compareSafetyQr(payload, { peerFingerprint: PEER_FP, number: NUMBER })).toBe('match');
  });

  it('andere Nummer → number-mismatch', () => {
    const payload = parseSafetyQr(
      buildSafetyQr({ generatorFingerprint: PEER_FP, number: OTHER_NUMBER }),
    );
    expect(compareSafetyQr(payload, { peerFingerprint: PEER_FP, number: NUMBER })).toBe(
      'number-mismatch',
    );
  });

  it('gleiche Nummer, fremder Fingerprint → fingerprint-mismatch', () => {
    const payload = parseSafetyQr(
      buildSafetyQr({ generatorFingerprint: OWN_FP, number: NUMBER }),
    );
    expect(compareSafetyQr(payload, { peerFingerprint: PEER_FP, number: NUMBER })).toBe(
      'fingerprint-mismatch',
    );
  });

  it('unbekannter Peer-Fingerprint prüft nur die Nummer', () => {
    const payload = parseSafetyQr(
      buildSafetyQr({ generatorFingerprint: OWN_FP, number: NUMBER }),
    );
    expect(compareSafetyQr(payload, { peerFingerprint: null, number: NUMBER })).toBe('match');
  });

  it('ohne lokale Nummer kein Match', () => {
    const payload = parseSafetyQr(
      buildSafetyQr({ generatorFingerprint: PEER_FP, number: NUMBER }),
    );
    expect(compareSafetyQr(payload, { peerFingerprint: PEER_FP, number: null })).toBe('invalid');
  });

  it('Fallback: reine Ziffern-Eingabe (ohne QR-Präfix) wird verglichen', () => {
    expect(compareSafetyText(NUMBER, { peerFingerprint: PEER_FP, number: NUMBER })).toBe('match');
    expect(compareSafetyText(formatSafetyNumber(NUMBER), { peerFingerprint: null, number: NUMBER })).toBe(
      'match',
    );
    expect(compareSafetyText(OTHER_NUMBER, { peerFingerprint: PEER_FP, number: NUMBER })).toBe(
      'number-mismatch',
    );
    expect(compareSafetyText('hallo', { peerFingerprint: PEER_FP, number: NUMBER })).toBe('invalid');
  });

  it('vollständiger QR-Text wird über compareSafetyText ebenfalls akzeptiert', () => {
    const text = buildSafetyQr({ generatorFingerprint: PEER_FP, number: NUMBER });
    expect(compareSafetyText(text, { peerFingerprint: PEER_FP, number: NUMBER })).toBe('match');
  });
});
