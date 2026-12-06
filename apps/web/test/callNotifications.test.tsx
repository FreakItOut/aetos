// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useCallNotifications } from '../src/notifications/useCallNotifications';
import { resetNotificationThrottle } from '../src/notifications/notifications';

class MockNotification {
  static permission: NotificationPermission = 'granted';
  static instances: MockNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(
    public title: string,
    public options?: NotificationOptions,
  ) {
    MockNotification.instances.push(this);
  }
}

type CallProps = {
  status: 'idle' | 'ringing' | 'connecting' | 'active' | 'error';
  incoming?: boolean;
  callId?: string | null;
};

beforeEach(() => {
  MockNotification.instances = [];
  MockNotification.permission = 'granted';
  vi.stubGlobal('Notification', MockNotification);
  // Nur im Hintergrund benachrichtigen (wie im echten Tab).
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
  resetNotificationThrottle();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetNotificationThrottle();
});

function renderCall(props: CallProps): void {
  renderHook(
    (current: CallProps) =>
      useCallNotifications({
        status: current.status,
        conversationId: 'c1',
        title: 'Team',
        incoming: current.incoming,
        callId: current.callId ?? null,
      }),
    { initialProps: props },
  );
}

describe('Anruf-Benachrichtigung: eingehend vs. ausgehend', () => {
  it('meldet einen eingehenden Anruf', () => {
    renderCall({ status: 'ringing', incoming: true, callId: 'call-1' });
    expect(MockNotification.instances).toHaveLength(1);
    expect(MockNotification.instances[0]?.title).toContain('Eingehender Anruf');
  });

  it('meldet einen ausgehenden Anruf nicht', () => {
    renderCall({ status: 'ringing', incoming: false, callId: 'call-2' });
    expect(MockNotification.instances).toHaveLength(0);
  });

  it('meldet denselben eingehenden Anruf nur einmal', () => {
    const { rerender } = renderHook(
      (current: CallProps) =>
        useCallNotifications({
          status: current.status,
          conversationId: 'c1',
          title: 'Team',
          incoming: current.incoming,
          callId: current.callId ?? null,
        }),
      { initialProps: { status: 'ringing', incoming: true, callId: 'call-3' } as CallProps },
    );
    expect(MockNotification.instances).toHaveLength(1);
    rerender({ status: 'ringing', incoming: true, callId: 'call-3' });
    expect(MockNotification.instances).toHaveLength(1);
  });
});
