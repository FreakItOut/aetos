// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ConversationSummary } from '@nexus/protocol';
import type { FileReference } from '@nexus/sdk';
import { MessageList } from '../src/chat/MessageList';
import { Composer, MAX_ATTACHMENT_BYTES } from '../src/chat/Composer';
import { FileAttachment } from '../src/chat/FileAttachment';
import type { ChatMessageView } from '../src/chat/messageModel';

const e2eeMock = vi.hoisted(() => ({ downloadFile: vi.fn() }));
const downloadFile = e2eeMock.downloadFile;

vi.mock('../src/e2ee/E2EEProvider', () => ({
  useE2EE: () => ({ e2ee: e2eeMock }),
}));

function conversation(overrides: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'c1',
    kind: 'dm',
    title: null,
    e2eeMode: 'ratchet',
    keyEpoch: 0,
    createdAt: '2026-01-01T10:00:00.000Z',
    members: [
      {
        userId: 'me',
        handle: 'me',
        displayName: 'Ich',
        role: 'member',
        joinedAt: '2026-01-01T10:00:00.000Z',
      },
      {
        userId: 'u1',
        handle: 'alice',
        displayName: 'Alice',
        role: 'member',
        joinedAt: '2026-01-01T10:00:00.000Z',
      },
    ],
    lastMessage: null,
    lastReadSeq: 99,
    unreadCount: 0,
    ...overrides,
  } as ConversationSummary;
}

function message(id: string, seq: number, body: string, replyToMessageId?: string): ChatMessageView {
  return {
    id,
    seq,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt: '2026-01-01T10:00:00.000Z',
    editedAt: null,
    body,
    replyToMessageId: replyToMessageId ?? null,
    status: 'sent',
  };
}

function renderList(
  messages: ChatMessageView[],
  conv: ConversationSummary = conversation(),
): void {
  render(
    <MessageList
      messages={messages}
      conversation={conv}
      myUserId="me"
      loading={false}
      hasMore={false}
      loadingOlder={false}
      onLoadOlder={vi.fn()}
      reactionsFor={() => []}
      readByUser={{}}
      onReply={vi.fn()}
      onToggleReaction={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
}

function rect(top: number, bottom: number): DOMRect {
  return {
    top,
    bottom,
    left: 0,
    right: 100,
    width: 100,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let scrolledIds: Array<string | null> = [];

beforeEach(() => {
  scrolledIds = [];
  HTMLElement.prototype.scrollIntoView = vi.fn(function (this: HTMLElement) {
    scrolledIds.push(this.getAttribute('data-message-id'));
  });
  downloadFile.mockReset();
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
  vi.clearAllMocks();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

describe('Sprung zur Antwort', () => {
  it('scrollt zur Originalnachricht und hebt sie hervor', async () => {
    renderList([
      message('m1', 1, 'Hallo Welt'),
      message('m2', 2, 'Antwort darauf', 'm1'),
    ]);

    fireEvent.click(screen.getByTestId('reply-jump'));

    await waitFor(() => expect(scrolledIds).toContain('m1'));
    expect(
      document.querySelector('[data-message-id="m1"] [data-highlighted="true"]'),
    ).not.toBeNull();
  });

  it('zeigt einen Hinweis, wenn das Original nicht geladen ist', async () => {
    renderList([
      message('m1', 1, 'Hallo Welt'),
      message('m2', 2, 'Antwort auf fehlend', 'nicht-geladen'),
    ]);

    fireEvent.click(screen.getByTestId('reply-jump'));

    const notice = await screen.findByTestId('reply-jump-notice');
    expect(notice.textContent).toContain('nicht geladen');
  });
});

describe('Ungelesen-Trenner', () => {
  it('sitzt vor der ersten ungelesenen Nachricht', () => {
    renderList(
      [message('m1', 1, 'gelesen'), message('m2', 2, 'auch gelesen'), message('m3', 3, 'neu')],
      conversation({ lastReadSeq: 2 }),
    );

    const separator = screen.getByTestId('unread-separator');
    expect(separator.textContent).toContain('Neue Nachrichten');
    expect(separator.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('m3');
  });

  it('zeigt „Zu neuen Nachrichten", wenn der Trenner weggescrollt ist', async () => {
    renderList(
      [message('m1', 1, 'gelesen'), message('m2', 2, 'neu')],
      conversation({ lastReadSeq: 1 }),
    );

    const list = screen.getByTestId('message-list');
    const target = document.querySelector<HTMLElement>('[data-message-id="m2"]');
    expect(target).not.toBeNull();
    list.getBoundingClientRect = () => rect(0, 400);
    Object.defineProperties(list, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 400 },
      scrollTop: { configurable: true, writable: true, value: 800 },
    });
    target!.getBoundingClientRect = () => rect(-500, -420);

    fireEvent.scroll(list);

    const button = await screen.findByTestId('jump-to-new');
    expect(button.textContent).toContain('Zu neuen Nachrichten');

    fireEvent.click(button);
    await waitFor(() => expect(scrolledIds).toContain('m2'));
    await waitFor(() => expect(screen.queryByTestId('jump-to-new')).toBeNull());
  });
});

describe('Composer Drag & Drop', () => {
  type ComposerProps = Parameters<typeof Composer>[0];

  function makeProps(overrides: Partial<ComposerProps> = {}): ComposerProps {
    return {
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

  it('zeigt den Drop-Zustand und meldet zu große Dateien sichtbar', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);
    const dropzone = screen.getByTestId('composer-dropzone');

    fireEvent.dragEnter(dropzone, { dataTransfer: { types: ['Files'], files: [] } });
    expect(screen.getByTestId('composer-drop-hint')).toBeTruthy();
    fireEvent.dragLeave(dropzone, { dataTransfer: { types: ['Files'], files: [] } });
    await waitFor(() => expect(screen.queryByTestId('composer-drop-hint')).toBeNull());

    const huge = new File(['zu groß'], 'riesig.bin', { type: 'application/octet-stream' });
    Object.defineProperty(huge, 'size', { value: MAX_ATTACHMENT_BYTES + 1 });
    fireEvent.drop(dropzone, { dataTransfer: { types: ['Files'], files: [huge] } });

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('zu groß'));
    expect(onSendFile).not.toHaveBeenCalled();
  });

  it('lehnt ausführbare Dateianhänge ab', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);
    const dropzone = screen.getByTestId('composer-dropzone');
    const exe = new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' });

    fireEvent.drop(dropzone, { dataTransfer: { types: ['Files'], files: [exe] } });

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('nicht erlaubt'),
    );
    expect(onSendFile).not.toHaveBeenCalled();
  });

  it('lädt eine gültige abgelegte Datei über die bestehende Upload-Logik hoch', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);
    const dropzone = screen.getByTestId('composer-dropzone');
    const file = new File(['hallo'], 'notiz.txt', { type: 'text/plain' });

    fireEvent.drop(dropzone, { dataTransfer: { types: ['Files'], files: [file] } });

    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(1));
    expect(onSendFile.mock.calls[0]?.[0]).toBe(file);
  });

  it('hängt eingefügte Dateien an', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);
    const image = new File(['png'], 'screenshot.png', { type: 'image/png' });

    fireEvent.paste(screen.getByTestId('message-input'), {
      clipboardData: { files: [image], items: [] },
    });

    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(1));
    expect(onSendFile.mock.calls[0]?.[0]).toBe(image);
  });

  it('Escape bricht eine laufende Antwort ab', () => {
    const onCancelReply = vi.fn();
    render(
      <Composer
        {...makeProps({
          replyTo: message('m1', 1, 'Original'),
          onCancelReply,
        })}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancelReply).toHaveBeenCalledTimes(1);
  });
});

describe('Datei-Vorschau', () => {
  const reference: FileReference = {
    attachmentId: 'a1',
    fileKey: 'key',
    name: 'foto.png',
    mime: 'image/png',
    size: 12,
    chunkCount: 1,
  };

  it('öffnet die Bildvorschau und schließt sie per Escape (Fokus zurück)', async () => {
    downloadFile.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    render(<FileAttachment reference={reference} />);

    const trigger = await screen.findByTestId('file-image-preview');
    expect(screen.getByTestId('file-download')).toBeTruthy();
    expect(screen.getByText('12 B · image/png')).toBeTruthy();

    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Bildvorschau: foto.png' });
    expect(dialog).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Bildvorschau: foto.png' })).toBeNull(),
    );
    expect(document.activeElement).toBe(trigger);
  });

  it('zeigt Text im nicht-modalen Vorschau-Panel', async () => {
    downloadFile.mockResolvedValue(new TextEncoder().encode('Zeile 1\nZeile 2'));
    render(
      <FileAttachment
        reference={{ ...reference, name: 'notiz.txt', mime: 'text/plain', size: 17 }}
      />,
    );

    fireEvent.click(screen.getByTestId('file-preview-open'));

    await waitFor(() =>
      expect(screen.getByTestId('file-text-preview').textContent).toContain('Zeile 1'),
    );
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.keyDown(screen.getByTestId('file-preview-open'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('file-text-preview')).toBeNull());
  });
});
