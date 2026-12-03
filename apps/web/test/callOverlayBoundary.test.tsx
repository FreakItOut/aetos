// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CallLoadingNotice, CallOverlayBoundary } from '../src/call/CallOverlayBoundary';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Boom(): ReactNode {
  throw new Error('lazy chunk failed');
}

describe('CallOverlayBoundary', () => {
  it('rendert Kinder im Normalfall', () => {
    render(
      <CallOverlayBoundary onEndCall={vi.fn()}>
        <p>Overlay ok</p>
      </CallOverlayBoundary>,
    );
    expect(screen.getByText('Overlay ok')).toBeTruthy();
  });

  it('P2-B: zeigt bei Lazy-Fehler eine Meldung und „Call beenden" ruft endCall', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onEndCall = vi.fn();

    render(
      <CallOverlayBoundary onEndCall={onEndCall}>
        <Boom />
      </CallOverlayBoundary>,
    );

    expect(screen.getByText(/Call-Ansicht konnte nicht geladen werden/)).toBeTruthy();
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-modal')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Call beenden' }));
    expect(onEndCall).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it('CallLoadingNotice ist ein sichtbarer Status-Hinweis', () => {
    render(<CallLoadingNotice />);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.getByText(/Call wird geladen/)).toBeTruthy();
  });
});
