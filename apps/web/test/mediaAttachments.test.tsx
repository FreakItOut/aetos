// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { FileReference } from '@nexus/sdk';

const e2eeMock = vi.hoisted(() => ({ downloadFile: vi.fn() }));
vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: e2eeMock }),
}));

import { FileAttachment, filePreviewKind } from '../src/chat/FileAttachment';

function reference(name: string, mime: string): FileReference {
  return {
    attachmentId: 'a1',
    fileKey: 'key',
    name,
    mime,
    size: 1024,
    chunkCount: 1,
  };
}

beforeEach(() => {
  e2eeMock.downloadFile.mockReset();
  e2eeMock.downloadFile.mockResolvedValue(new Uint8Array([1, 2, 3]));
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:media'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Audio/Video-Anhänge', () => {
  it('erkennt audio/video MIME-Typen', () => {
    expect(filePreviewKind('audio/webm', 'voice.webm')).toBe('audio');
    expect(filePreviewKind('video/mp4', 'clip.mp4')).toBe('video');
  });

  it('rendert einen Audio-Player ohne Autoplay und revoket beim Unmount', async () => {
    const { unmount } = render(
      <FileAttachment reference={reference('voice.webm', 'audio/webm')} />,
    );
    const player = (await screen.findByTestId('file-audio-player')) as HTMLAudioElement;
    expect(player.getAttribute('src')).toBe('blob:media');
    expect(player.autoplay).toBe(false);
    expect(player.controls).toBe(true);

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:media');
  });

  it('rendert einen Video-Player mit controls', async () => {
    render(<FileAttachment reference={reference('clip.mp4', 'video/mp4')} />);
    const player = (await screen.findByTestId('file-video-player')) as HTMLVideoElement;
    expect(player.controls).toBe(true);
    expect(player.autoplay).toBe(false);
  });
});
