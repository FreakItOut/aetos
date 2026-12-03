import { describe, expect, it } from 'vitest';
import type { CallSummary } from '@nexus/protocol';
import {
  CALL_DIRECTION_LABEL,
  CALL_HISTORY_STATUS_LABEL,
  INCOMING_CALL_TTL_MS,
  callDirection,
  callDurationLabel,
  callDurationMs,
  callHistoryStatus,
  incomingCallRemainingMs,
  incomingCallRemainingSeconds,
  mergeCallPages,
  nextCallHistoryBefore,
  shouldRingForInvite,
} from '../src/call/callSignaling';

function call(overrides: Partial<CallSummary> = {}): CallSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    conversationId: '22222222-2222-4222-8222-222222222222',
    state: 'ringing',
    initiatorUserId: '33333333-3333-4333-8333-333333333333',
    initiatorName: 'Alice',
    startedAt: '2026-12-03T20:00:00.000Z',
    answeredAt: null,
    endedAt: null,
    endReason: null,
    ...overrides,
  };
}

describe('Klingel-Countdown', () => {
  it('zählt im 60-s-Fenster rückwärts und endet bei 0', () => {
    const startedAt = '2026-12-03T20:00:00.000Z';
    const base = Date.parse(startedAt);
    const ringing = call({ startedAt });

    expect(INCOMING_CALL_TTL_MS).toBe(60_000);
    expect(incomingCallRemainingMs(ringing, base)).toBe(60_000);
    expect(incomingCallRemainingMs(ringing, base + 12_500)).toBe(47_500);
    expect(incomingCallRemainingSeconds(ringing, base + 12_500)).toBe(48);
    expect(incomingCallRemainingMs(ringing, base + 90_000)).toBe(0);
  });

  it('klingelt nur für ringing ohne endedAt', () => {
    expect(shouldRingForInvite(call())).toBe(true);
    expect(shouldRingForInvite(call({ state: 'active' }))).toBe(false);
    expect(shouldRingForInvite(call({ endedAt: '2026-12-03T20:00:59.000Z' }))).toBe(false);
  });
});

describe('Anrufhistorie: Richtung/Status/Dauer', () => {
  it('Richtung aus Sicht des eigenen Nutzers', () => {
    const call1 = call({ initiatorUserId: 'me' });
    expect(callDirection(call1, 'me')).toBe('outgoing');
    expect(CALL_DIRECTION_LABEL.outgoing).toBe('Ausgehend');
    expect(callDirection(call1, 'other')).toBe('incoming');
    expect(CALL_DIRECTION_LABEL.incoming).toBe('Eingehend');
  });

  it('Status: angenommen/verpasst/abgelehnt/beendet/klingelt', () => {
    expect(callHistoryStatus(call({ state: 'active', answeredAt: '2026-12-03T20:00:05.000Z' }))).toBe(
      'answered',
    );
    expect(callHistoryStatus(call({ state: 'missed', endReason: 'timeout' }))).toBe('missed');
    expect(callHistoryStatus(call({ state: 'declined', endReason: 'declined' }))).toBe('declined');
    expect(callHistoryStatus(call({ state: 'ended', endReason: 'ended' }))).toBe('ended');
    expect(callHistoryStatus(call({ state: 'ringing' }))).toBe('ringing');
    expect(CALL_HISTORY_STATUS_LABEL.answered).toBe('Angenommen');
    expect(CALL_HISTORY_STATUS_LABEL.missed).toBe('Verpasst');
    expect(CALL_HISTORY_STATUS_LABEL.declined).toBe('Abgelehnt');
  });

  it('Dauer nur zwischen answeredAt und endedAt', () => {
    const answered = call({
      state: 'ended',
      answeredAt: '2026-12-03T20:00:05.000Z',
      endedAt: '2026-12-03T20:01:10.000Z',
    });
    expect(callDurationMs(answered)).toBe(65_000);
    expect(callDurationLabel(answered)).toBe('1:05');

    const missed = call({ state: 'missed' });
    expect(callDurationMs(missed)).toBeNull();
    expect(callDurationLabel(missed)).toBe('—');
  });

  it('Seiten deduplizieren und Cursor liefern', () => {
    const first = call({ id: 'a', startedAt: '2026-12-03T20:00:00.000Z' });
    const second = call({ id: 'b', startedAt: '2026-12-02T20:00:00.000Z' });
    expect(mergeCallPages([first], [first, second]).map((item) => item.id)).toEqual(['a', 'b']);
    expect(nextCallHistoryBefore([first, second])).toBe('2026-12-02T20:00:00.000Z');
    expect(nextCallHistoryBefore([])).toBeNull();
  });
});
