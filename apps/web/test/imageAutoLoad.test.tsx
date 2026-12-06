// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { FileReference } from '@nexus/sdk';
import {
  DEFAULT_PREFERENCES,
  resetPreferencesCache,
  updatePreferences,
} from '../src/lib/preferences';

const e2eeMock = vi.hoisted(() => ({ downloadFile: vi.fn() }));

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: e2eeMock }),
}));

import { FileAttachment, resetImageLoadRequests } from '../src/chat/FileAttachment';

const reference: FileReference = {
  attachmentId: 'a1',
  fileKey: 'key',
  name: 'foto.png',
  mime: 'image/png',
  size: 12,
  chunkCount: 1,
};

beforeEach(() => {
  localStorage.clear();
  resetPreferencesCache();
  resetImageLoadRequests();
  updatePreferences({ chat: { ...DEFAULT_PREFERENCES.chat, autoLoadImages: false } });
  e2eeMock.downloadFile.mockReset();
  e2eeMock.downloadFile.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(() => 'blob:preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  resetPreferencesCache();
  resetImageLoadRequests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Bilder automatisch laden', () => {
  it('zeigt bei ausgeschalteter Option nur einen Platzhalter und lädt erst auf Klick', async () => {
    render(<FileAttachment reference={reference} />);

    expect(screen.getByTestId('file-image-placeholder')).toBeTruthy();
    expect(screen.queryByTestId('file-image-preview')).toBeNull();
    expect(e2eeMock.downloadFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('file-image-load'));

    await waitFor(() => expect(e2eeMock.downloadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('file-image-preview')).toBeTruthy());
    expect(screen.queryByTestId('file-image-placeholder')).toBeNull();
  });

  it('lädt bei aktivierter Option weiterhin automatisch', async () => {
    updatePreferences({ chat: { ...DEFAULT_PREFERENCES.chat, autoLoadImages: true } });
    render(<FileAttachment reference={reference} />);

    await waitFor(() => expect(e2eeMock.downloadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('file-image-preview')).toBeTruthy());
  });

  it('entschlüsselt auto-geladene Bilder erst bei Viewport-Nähe und revoket URLs', async () => {
    updatePreferences({ chat: { ...DEFAULT_PREFERENCES.chat, autoLoadImages: true } });
    let callback: IntersectionObserverCallback | null = null;
    const disconnect = vi.fn();
    class MockIntersectionObserver {
      constructor(observerCallback: IntersectionObserverCallback) {
        callback = observerCallback;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = disconnect;
      takeRecords = vi.fn(() => []);
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    const { unmount } = render(<FileAttachment reference={reference} />);
    expect(e2eeMock.downloadFile).not.toHaveBeenCalled();
    expect(screen.getByTestId('file-image-skeleton')).toBeTruthy();

    await act(async () => {
      callback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });

    await waitFor(() => expect(e2eeMock.downloadFile).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('file-image-preview')).toBeTruthy());
    expect(disconnect).toHaveBeenCalled();

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('behält „Bild laden" über den Remount nach Serverbestätigung', async () => {
    e2eeMock.downloadFile
      .mockImplementationOnce(() => new Promise<Uint8Array>(() => undefined))
      .mockResolvedValueOnce(new Uint8Array([1, 2, 3, 4]));

    const { rerender } = render(<FileAttachment key="local:m1" reference={reference} />);
    fireEvent.click(screen.getByTestId('file-image-load'));
    await waitFor(() => expect(e2eeMock.downloadFile).toHaveBeenCalledTimes(1));

    // Serverkopie ersetzt die optimistische Nachricht → neuer Key/Remount.
    rerender(<FileAttachment key="server:m1" reference={reference} />);

    await waitFor(() => expect(e2eeMock.downloadFile).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('file-image-placeholder')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('file-image-preview')).toBeTruthy());
  });
});
