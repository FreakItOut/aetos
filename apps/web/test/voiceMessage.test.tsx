// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Composer } from '../src/chat/Composer';

type ComposerProps = Parameters<typeof Composer>[0];

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm;codecs=opus';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(public stream: unknown) {}

  start(): void {
    this.state = 'recording';
  }

  stop(): void {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['voice-bytes'], { type: this.mimeType }) });
    this.onstop?.();
  }
}

function makeProps(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    conversationId: 'conv-a',
    disabled: false,
    sending: false,
    replyTo: null,
    editing: null,
    onCancelReply: vi.fn(),
    onCancelEdit: vi.fn(),
    onSendText: vi.fn().mockResolvedValue(undefined),
    onSubmitEdit: vi.fn().mockResolvedValue(undefined),
    onSendFile: vi.fn().mockResolvedValue(undefined),
    onTyping: vi.fn(),
    onStopTyping: vi.fn(),
    ...overrides,
  };
}

const stopTrack = vi.fn();

beforeEach(() => {
  localStorage.clear();
  stopTrack.mockReset();
  MockMediaRecorder.isTypeSupported.mockReturnValue(true);
  vi.stubGlobal('MediaRecorder', MockMediaRecorder);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: stopTrack }] })),
    },
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Sprachnachrichten im Composer', () => {
  it('startet, stoppt und sendet über die sendFile-Pipeline', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);

    fireEvent.click(screen.getByTestId('voice-record'));
    await screen.findByTestId('voice-recorder');
    expect(screen.getByTestId('voice-timer').textContent).toBe('0:00');

    fireEvent.click(screen.getByTestId('voice-stop'));

    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(1));
    const file = onSendFile.mock.calls[0]?.[0] as File;
    expect(file.name).toMatch(/^voice-\d+s\.webm$/);
    expect(file.type).toContain('audio/webm');
    expect(screen.queryByTestId('voice-recorder')).toBeNull();
    expect(stopTrack).toHaveBeenCalled();
  });

  it('bricht die Aufnahme ohne Upload ab', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);

    fireEvent.click(screen.getByTestId('voice-record'));
    await screen.findByTestId('voice-recorder');
    fireEvent.click(screen.getByTestId('voice-cancel'));

    await waitFor(() => expect(screen.queryByTestId('voice-recorder')).toBeNull());
    expect(onSendFile).not.toHaveBeenCalled();
    expect(stopTrack).toHaveBeenCalled();
  });

  it('zeigt einen verständlichen Fehler bei verweigertem Mikrofon', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => {
          throw new DOMException('denied', 'NotAllowedError');
        }),
      },
    });
    render(<Composer {...makeProps()} />);
    fireEvent.click(screen.getByTestId('voice-record'));

    await waitFor(() =>
      expect(screen.getByTestId('voice-error').textContent).toContain('Mikrofonzugriff'),
    );
    expect(screen.queryByTestId('voice-recorder')).toBeNull();
  });

  it('meldet fehlende Browser-Unterstützung', async () => {
    vi.stubGlobal('MediaRecorder', undefined);
    render(<Composer {...makeProps()} />);
    fireEvent.click(screen.getByTestId('voice-record'));
    await waitFor(() =>
      expect(screen.getByTestId('voice-error').textContent).toContain('nicht unterstützt'),
    );
  });

  it('bleibt nach StrictMode-Unmount/Remount bedienbar', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(
      <StrictMode>
        <Composer {...makeProps({ onSendFile })} />
      </StrictMode>,
    );

    fireEvent.click(screen.getByTestId('voice-record'));
    await screen.findByTestId('voice-recorder');

    fireEvent.click(screen.getByTestId('voice-stop'));
    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(1));
  });
});
