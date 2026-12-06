// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetUnreadBadgeCache, syncUnreadBadge } from '../src/lib/unreadBadge';
import { waitForAssertion } from './helpers/timing';

const invoke = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@tauri-apps/api/core', () => ({ invoke }));

beforeEach(() => {
  localStorage.clear();
  resetUnreadBadgeCache();
  document.title = 'Aetos';
  document.head.innerHTML = '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />';
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  invoke.mockClear();
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {};
});

afterEach(() => {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  resetUnreadBadgeCache();
  vi.restoreAllMocks();
});

describe('Ungelesen-Badge in Tauri', () => {
  it('setzt den Fenstertitel über den Rust-Command', async () => {
    const result = syncUnreadBadge({ count: 3, enabled: true });
    expect(result.title).toBe('(3) Aetos');

    await waitForAssertion(() => expect(invoke).toHaveBeenCalled());
    expect(invoke).toHaveBeenCalledWith('set_window_unread_badge', {
      count: 3,
      title: '(3) Aetos',
    });
  });

  it('entfernt Badge und Zähler bei 0', async () => {
    syncUnreadBadge({ count: 2, enabled: true });
    await waitForAssertion(() => expect(invoke).toHaveBeenCalledTimes(1));

    const result = syncUnreadBadge({ count: 0, enabled: true });
    expect(result.title).toBe('Aetos');

    await waitForAssertion(() =>
      expect(invoke).toHaveBeenLastCalledWith('set_window_unread_badge', {
        count: 0,
        title: 'Aetos',
      }),
    );
  });

  it('sendet bei deaktivierter Einstellung 0', async () => {
    syncUnreadBadge({ count: 4, enabled: false });
    await waitForAssertion(() =>
      expect(invoke).toHaveBeenLastCalledWith('set_window_unread_badge', {
        count: 0,
        title: 'Aetos',
      }),
    );
  });
});
