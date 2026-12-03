import { describe, expect, it } from 'vitest';
import {
  addTyping,
  removeTyping,
  pruneTyping,
  isTyping,
  activeTypingKeys,
  shouldSendTypingStart,
  EMPTY_TYPING,
  TYPING_TIMEOUT_MS,
  TYPING_STOP_DELAY_MS,
  TYPING_START_INTERVAL_MS,
} from '../src/chat/typing';

describe('Typing-Timeout (eingehend, 6 s)', () => {
  it('Nutzer ist 6 s nach start sichtbar, danach abgelaufen', () => {
    const now = 1_000_000;
    let state = addTyping(EMPTY_TYPING, 'alice', now);
    expect(isTyping(state, 'alice', now + TYPING_TIMEOUT_MS - 1)).toBe(true);
    expect(isTyping(state, 'alice', now + TYPING_TIMEOUT_MS)).toBe(false);
    // prune entfernt abgelaufene
    state = pruneTyping(state, now + TYPING_TIMEOUT_MS + 1);
    expect(state).toEqual({});
  });

  it('TYPING_TIMEOUT_MS ist 6000', () => {
    expect(TYPING_TIMEOUT_MS).toBe(6000);
  });

  it('neuer start verlängert das Fenster', () => {
    let state = addTyping(EMPTY_TYPING, 'a', 0);
    state = addTyping(state, 'a', 3000);
    expect(isTyping(state, 'a', 3000 + 5999)).toBe(true);
    expect(isTyping(state, 'a', 3000 + 6000)).toBe(false);
  });

  it('stop entfernt sofort', () => {
    let state = addTyping(EMPTY_TYPING, 'a', 0);
    state = removeTyping(state, 'a');
    expect(isTyping(state, 'a', 1)).toBe(false);
    expect(activeTypingKeys(state, 1)).toEqual([]);
  });

  it('activeTypingKeys filtert abgelaufene + exkludiert eigene ID', () => {
    const now = 10_000;
    let state = addTyping(EMPTY_TYPING, 'alice', now);
    state = addTyping(state, 'me', now);
    state = addTyping(state, 'bob', now - TYPING_TIMEOUT_MS - 1); // abgelaufen
    expect(activeTypingKeys(state, now, ['me'])).toEqual(['alice']);
  });
});

describe('Typing ausgehend', () => {
  it('Stop-Delay nach 2 s Inaktivität', () => {
    expect(TYPING_STOP_DELAY_MS).toBe(2000);
  });

  it('start-Throttle: nicht häufiger als TYPING_START_INTERVAL_MS', () => {
    expect(shouldSendTypingStart(null, 1000)).toBe(true);
    expect(shouldSendTypingStart(1000, 1000 + TYPING_START_INTERVAL_MS - 1)).toBe(false);
    expect(shouldSendTypingStart(1000, 1000 + TYPING_START_INTERVAL_MS)).toBe(true);
  });
});
