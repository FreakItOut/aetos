import { describe, expect, it } from 'vitest';
import {
  CALL_KEY_OWNER_WAIT_MS,
  CALL_KEY_RANK_WAIT_MAX_MS,
  CALL_KEY_SETTLE_MS,
  KEY_WATCH_INTERVAL_MS,
  addParticipant,
  callKeyRank,
  callKeyWaitPlan,
  canStartCall,
  identityBelongsToUser,
  keyFingerprint,
  remoteEncryptionState,
  waitForCallKey,
  formatDuration,
  mapQuality,
  nextScreenShare,
  qualityLabel,
  removeParticipant,
  setActiveSpeakers,
  setSpeaking,
  toggleMute,
  type CallParticipantState,
} from '../src/call/callState';

const alice: CallParticipantState = { identity: 'alice', name: 'Alice', isSpeaking: false };
const bob: CallParticipantState = { identity: 'bob', name: 'Bob', isSpeaking: false };

describe('Teilnehmer', () => {
  it('hinzufügen (dedupe per identity, aktualisiert)', () => {
    let list = addParticipant([], alice);
    list = addParticipant(list, bob);
    expect(list.map((p) => p.identity)).toEqual(['alice', 'bob']);

    list = addParticipant(list, { ...alice, name: 'Alice (neu)' });
    expect(list.filter((p) => p.identity === 'alice')).toHaveLength(1);
    expect(list.find((p) => p.identity === 'alice')?.name).toBe('Alice (neu)');
  });

  it('entfernen', () => {
    const list = removeParticipant([alice, bob], 'alice');
    expect(list.map((p) => p.identity)).toEqual(['bob']);
  });
});

describe('Speaking', () => {
  it('setzt das Flag eines Teilnehmers', () => {
    const list = setSpeaking([alice, bob], 'alice', true);
    expect(list.find((p) => p.identity === 'alice')?.isSpeaking).toBe(true);
    expect(list.find((p) => p.identity === 'bob')?.isSpeaking).toBe(false);
  });

  it('setActiveSpeakers ersetzt die Flags exakt', () => {
    const list = setActiveSpeakers([{ ...alice, isSpeaking: true }, bob], ['bob']);
    expect(list).toEqual([
      { identity: 'alice', name: 'Alice', isSpeaking: false },
      { identity: 'bob', name: 'Bob', isSpeaking: true },
    ]);
  });
});

describe('Mute', () => {
  it('toggle', () => {
    expect(toggleMute(false)).toBe(true);
    expect(toggleMute(true)).toBe(false);
  });
});

describe('Screen-Share', () => {
  it('gleicher Modus → aus, anderer Modus → wechseln', () => {
    expect(nextScreenShare('off', 'text')).toBe('text');
    expect(nextScreenShare('text', 'text')).toBe('off');
    expect(nextScreenShare('text', 'motion')).toBe('motion');
  });
});

describe('Qualitäts-Mapping', () => {
  it('excellent/good/poor(lost)/unknown', () => {
    expect(mapQuality('excellent')).toBe('excellent');
    expect(mapQuality('good')).toBe('good');
    expect(mapQuality('poor')).toBe('poor');
    expect(mapQuality('lost')).toBe('poor');
    expect(mapQuality('whatever')).toBe('unknown');
    expect(mapQuality(undefined)).toBe('unknown');
  });

  it('Labels', () => {
    expect(qualityLabel('excellent')).toBe('Sehr gut');
    expect(qualityLabel('poor')).toBe('Schwach');
  });
});

describe('Dauerformat', () => {
  it('0:00 / 59:59 / 1:00:00', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(59 * 60 * 1000 + 59 * 1000)).toBe('59:59');
    expect(formatDuration(60 * 60 * 1000)).toBe('1:00:00');
  });

  it('negative/gerundete Werte', () => {
    expect(formatDuration(-5000)).toBe('0:00');
    expect(formatDuration(61 * 60 * 1000 + 1000)).toBe('1:01:01');
  });
});

describe('SFrame-Call-Key', () => {
  it('CALL_KEY_SETTLE_MS ist 3000 ms (Parallelstart/Nachzügler)', () => {
    expect(CALL_KEY_SETTLE_MS).toBe(3000);
  });

  it('Key-Watch-Intervall ist 1000 ms', () => {
    expect(KEY_WATCH_INTERVAL_MS).toBe(1000);
  });

  it('callKeyRank/WaitPlan: niedrigste User-ID = 0, unbekannter Nutzer = letzter', () => {
    const ids = ['bob', 'alice', 'carol', 'alice'];
    expect(callKeyRank(ids, 'alice')).toBe(0);
    expect(callKeyRank(ids, 'bob')).toBe(1);
    expect(callKeyRank(ids, 'carol')).toBe(2);
    expect(callKeyRank(ids, 'unknown')).toBe(3);
    expect(callKeyWaitPlan(ids, 'bob')).toEqual({ rank: 1, waitMs: CALL_KEY_OWNER_WAIT_MS });
    expect(callKeyWaitPlan(ids, 'alice')).toEqual({ rank: 0, waitMs: 0 });
    expect(callKeyWaitPlan(ids, 'unknown').waitMs).toBe(3 * CALL_KEY_OWNER_WAIT_MS);
    expect(CALL_KEY_OWNER_WAIT_MS).toBe(1500);
  });

  it('Identity gehört zum User: userId:deviceId, reine User-ID, sonst nicht', () => {
    const userId = '11111111-1111-4111-8111-111111111111';
    expect(identityBelongsToUser(`${userId}:device-a`, userId)).toBe(true);
    expect(identityBelongsToUser(userId, userId)).toBe(true);
    expect(identityBelongsToUser('22222222-2222-4222-8222-222222222222:device-a', userId)).toBe(false);
    expect(identityBelongsToUser(`${userId}extra:device-a`, userId)).toBe(false);
    expect(identityBelongsToUser(`${userId}:device-a`, '')).toBe(false);
  });

  it('remoteEncryptionState: alle/teilweise/keine Remote-Tracks', () => {
    const participant = (...publications: Array<{ isEncrypted?: boolean | undefined; track?: unknown }>) => ({
      trackPublications: publications,
    });
    expect(
      remoteEncryptionState([
        participant({ track: {}, isEncrypted: true }, { track: {}, isEncrypted: true }),
      ]),
    ).toBe('all');
    expect(
      remoteEncryptionState([
        participant({ track: {}, isEncrypted: true }, { track: {}, isEncrypted: false }),
      ]),
    ).toBe('partial');
    expect(remoteEncryptionState([])).toBe('unknown');
    // Keine abonnierten Tracks → nichts prüfbar.
    expect(remoteEncryptionState([participant({ track: null, isEncrypted: true })])).toBe('unknown');
  });

  it('Rank-Wait ist unabhängig von der Mitgliederzahl gedeckelt', () => {    const many = Array.from({ length: 40 }, (_, index) => `user-${index}`);
    expect(callKeyWaitPlan(many, 'user-39').waitMs).toBe(CALL_KEY_RANK_WAIT_MAX_MS);
    expect(CALL_KEY_RANK_WAIT_MAX_MS).toBe(5000);
  });

  it('waitForCallKey: adoptiert gepollten Key, Timeout liefert null, Abbruch sofort', async () => {
    const key = { key: 'k', ownerUserId: 'owner', expiresAt: 1_000 };
    let polls = 0;
    const adopted = await waitForCallKey({
      getKey: () => (++polls >= 3 ? key : null),
      wait: async () => undefined,
      isCurrent: () => true,
      timeoutMs: 1000,
      intervalMs: 1,
    });
    expect(adopted).toBe(key);

    const timedOut = await waitForCallKey({
      getKey: () => null,
      wait: async () => undefined,
      isCurrent: () => true,
      timeoutMs: 5,
      intervalMs: 1,
    });
    expect(timedOut).toBeNull();

    const aborted = await waitForCallKey({
      getKey: () => null,
      wait: async () => undefined,
      isCurrent: () => false,
      timeoutMs: 1000,
      intervalMs: 1,
    });
    expect(aborted).toBeNull();
  });

  it('keyFingerprint: deterministic, 8 Hex, ändert sich bei anderem Key', async () => {
    const first = await keyFingerprint('call-key-a');
    const same = await keyFingerprint('call-key-a');
    const other = await keyFingerprint('call-key-b');
    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(first).toBe(same);
    expect(other).not.toBe(first);
  });
});

describe('canStartCall', () => {
  it('nur aus idle/error und mit Konversation', () => {
    expect(canStartCall('idle', 'c1')).toBe(true);
    expect(canStartCall('error', 'c1')).toBe(true);
    expect(canStartCall('connecting', 'c1')).toBe(false);
    expect(canStartCall('active', 'c1')).toBe(false);
    expect(canStartCall('idle', null)).toBe(false);
  });
});
