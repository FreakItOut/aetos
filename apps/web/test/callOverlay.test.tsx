// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RemoteTrack } from 'livekit-client';
import { CallOverlay } from '../src/call/CallOverlay';
import type { UseCallResult } from '../src/call/useCall';

function videoTrack(): {
  track: RemoteTrack;
  attach: ReturnType<typeof vi.fn>;
  detach: ReturnType<typeof vi.fn>;
} {
  const attach = vi.fn((element: HTMLVideoElement) => element);
  const detach = vi.fn(() => []);
  return { track: { attach, detach } as unknown as RemoteTrack, attach, detach };
}

function makeCall(overrides: Partial<UseCallResult> = {}): UseCallResult {
  return {
    status: 'active',
    error: null,
    notice: null,
    conversationId: 'c1',
    participants: [{ identity: 'alice', name: 'Alice', isSpeaking: true }],
    micEnabled: true,
    screenShare: 'off',
    quality: 'good',
    durationMs: 1000,
    durationLabel: '0:01',
    micDevices: [],
    activeMicDeviceId: null,
    remoteScreen: null,
    sframe: false,
    keyFingerprint: null,
    screenEncrypted: false,
    remoteEncryption: 'unknown',
    startCall: vi.fn(),
    endCall: vi.fn(),
    toggleMic: vi.fn(),
    setScreenShareMode: vi.fn(),
    selectMicDevice: vi.fn(),
    refreshDevices: vi.fn(),
    clearError: vi.fn(),
    ...overrides,
  } as unknown as UseCallResult;
}

afterEach(cleanup);

describe('CallOverlay ist kein Modal', () => {
  it('rendert als Region ohne Dialog/aria-modal', () => {
    render(<CallOverlay call={makeCall()} title="Team" />);
    const panel = screen.getByTestId('call-overlay');
    expect(panel.getAttribute('role')).toBeNull();
    expect(panel.getAttribute('aria-modal')).toBeNull();
    expect(panel.tagName).toBe('ASIDE');
    expect(screen.getByRole('complementary', { name: 'Sprachchat' })).toBe(panel);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Escape beendet den Call nicht (nur „Verlassen“)', () => {
    const endCall = vi.fn();
    render(<CallOverlay call={makeCall({ endCall })} title="Team" />);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(endCall).not.toHaveBeenCalled();
  });

  it('lässt sich mobil zur kompakten Call-Leiste einklappen', () => {
    render(<CallOverlay call={makeCall()} title="Team" />);
    fireEvent.click(screen.getByTestId('call-collapse'));
    expect(screen.getByTestId('call-expand')).toBeTruthy();
    expect(screen.getByTestId('call-mute')).toBeTruthy();
    expect(screen.getByTestId('call-leave').textContent).toContain('Verlassen');
    expect(screen.getByText('Team')).toBeTruthy();
    fireEvent.click(screen.getByTestId('call-expand'));
    expect(screen.getByTestId('call-participants')).toBeTruthy();
  });
});

describe('CallOverlay „Für alle beenden"', () => {
  it('zeigt den dezenten Button nur mit canEndCallForAll und ruft endCallForAll', () => {
    const endCallForAll = vi.fn();
    render(
      <CallOverlay
        call={makeCall({ canEndCallForAll: true, endCallForAll })}
        title="Team"
      />,
    );

    const button = screen.getByTestId('call-end-all');
    expect(button.textContent).toContain('Für alle beenden');
    expect(button.getAttribute('title')).toContain('alle Teilnehmer');
    fireEvent.click(button);
    expect(endCallForAll).toHaveBeenCalledTimes(1);
  });

  it('ohne canEndCallForAll (Nicht-Initiator/1:1) kein Button', () => {
    render(<CallOverlay call={makeCall({ canEndCallForAll: false })} title="Team" />);
    expect(screen.queryByTestId('call-end-all')).toBeNull();
    expect(screen.getByTestId('call-leave')).toBeTruthy();
  });
});

describe('CallOverlay Remote-Screen-Video', () => {
  it('rendert remote-screen und attached/detached den Track', () => {
    const { track, attach, detach } = videoTrack();
    const { unmount } = render(
      <CallOverlay
        call={makeCall({ remoteScreen: { track, participantName: 'Alice', participantIdentity: 'alice' } })}
        title="Team"
      />,
    );

    const video = screen.getByTestId('remote-screen');
    expect(attach).toHaveBeenCalledWith(video);
    expect(screen.getByText(/Bildschirm von Alice/)).toBeTruthy();

    unmount();
    expect(detach).toHaveBeenCalledWith(video);
  });

  it('zeigt keine Video-Fläche ohne Remote-Screen-Track', () => {
    render(<CallOverlay call={makeCall()} title="Team" />);
    expect(screen.queryByTestId('remote-screen')).toBeNull();
  });

  it('stellt die QA-TestIDs bereit (Overlay, Teilnehmer, Buttons)', () => {
    const { container } = render(<CallOverlay call={makeCall()} title="Team" />);

    expect(screen.getByTestId('call-overlay')).toBeTruthy();
    expect(screen.getByTestId('call-participants')).toBeTruthy();
    expect(screen.getByTestId('call-mute')).toBeTruthy();
    expect(screen.getByTestId('call-share-text')).toBeTruthy();
    expect(screen.getByTestId('call-share-motion')).toBeTruthy();
    expect(screen.getByTestId('call-leave')).toBeTruthy();

    const participant = container.querySelector('[data-testid="participant"]');
    expect(participant?.getAttribute('data-identity')).toBe('alice');
  });

  it('zeigt den Stop-Button nur bei aktiver Freigabe', () => {
    render(<CallOverlay call={makeCall({ screenShare: 'text' })} title="Team" />);
    expect(screen.getByTestId('call-share-stop')).toBeTruthy();
  });
});

describe('CallOverlay SFrame-Badge', () => {
  it('zeigt SFrame-Badge + E2EE-Hinweis bei call.sframe', () => {
    render(<CallOverlay call={makeCall({ sframe: true })} title="Team" />);
    expect(screen.getByTestId('call-sframe')).toBeTruthy();
    expect(screen.getByText(/E2EE \(SFrame\)/)).toBeTruthy();
    expect(screen.getByText(/Ende-zu-Ende-verschlüsselt/)).toBeTruthy();
  });

  it('ohne SFrame kein Badge, aber DTLS-Hinweis', () => {
    render(<CallOverlay call={makeCall({ sframe: false })} title="Team" />);
    expect(screen.queryByTestId('call-sframe')).toBeNull();
    expect(screen.getByText(/DTLS-SRTP/)).toBeTruthy();
  });

  it('zeigt Key-Fingerprint und Screen-Encrypted-Status (QA-TestIDs)', () => {
    render(
      <CallOverlay
        call={makeCall({ sframe: true, keyFingerprint: '1a2b3c4d', screenEncrypted: true })}
        title="Team"
      />,
    );
    expect(screen.getByTestId('call-key-fp').textContent).toContain('1a2b3c4d');
    expect(screen.getByTestId('call-screen-encrypted').textContent).toBe('true');
  });

  it('Screen-Encrypted false ohne verschlüsselte Screen-Publication', () => {
    render(<CallOverlay call={makeCall({ screenEncrypted: false })} title="Team" />);
    expect(screen.getByTestId('call-screen-encrypted').textContent).toBe('false');
  });

  it('Remote-E2EE all: SFrame-Badge, keine Warnung', () => {
    render(<CallOverlay call={makeCall({ sframe: true, remoteEncryption: 'all' })} title="Team" />);
    expect(screen.getByTestId('call-remote-e2ee').textContent).toBe('all');
    expect(screen.getByTestId('call-sframe')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Remote-E2EE partial: Warnung sichtbar, kein Erfolgs-Badge', () => {
    render(<CallOverlay call={makeCall({ sframe: true, remoteEncryption: 'partial' })} title="Team" />);
    expect(screen.getByTestId('call-remote-e2ee').textContent).toBe('partial');
    expect(screen.queryByTestId('call-sframe')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('keine SFrame-Verschlüsselung');
  });

  it('Remote-E2EE unknown ohne Remotes', () => {
    render(<CallOverlay call={makeCall({ sframe: true })} title="Team" />);
    expect(screen.getByTestId('call-remote-e2ee').textContent).toBe('unknown');
  });
});
