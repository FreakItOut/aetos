// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Composer } from '../src/chat/Composer';

type ComposerProps = Parameters<typeof Composer>[0];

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

function input(): HTMLTextAreaElement {
  return screen.getByTestId('message-input') as HTMLTextAreaElement;
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('Composer Entwürfe', () => {
  it('speichert pro Konversation und stellt den Entwurf wieder her', () => {
    const { unmount } = render(<Composer {...makeProps()} />);
    fireEvent.change(input(), { target: { value: 'Hallo Entwurf' } });
    expect(localStorage.getItem('nexus.draft.conv-a')).toBe('Hallo Entwurf');

    unmount();
    render(<Composer {...makeProps()} />);
    expect(input().value).toBe('Hallo Entwurf');
  });

  it('wechselt Entwürfe mit der Konversation', () => {
    const { rerender } = render(<Composer {...makeProps()} />);
    fireEvent.change(input(), { target: { value: 'für A' } });

    rerender(<Composer {...makeProps({ conversationId: 'conv-b' })} />);
    expect(input().value).toBe('');

    fireEvent.change(input(), { target: { value: 'für B' } });
    rerender(<Composer {...makeProps({ conversationId: 'conv-a' })} />);
    expect(input().value).toBe('für A');
  });

  it('löscht den Entwurf nach erfolgreichem Senden', async () => {
    const onSendText = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendText })} />);
    fireEvent.change(input(), { target: { value: 'wird gesendet' } });
    expect(localStorage.getItem('nexus.draft.conv-a')).toBe('wird gesendet');

    fireEvent.click(screen.getByTestId('message-send'));
    await waitFor(() => expect(onSendText).toHaveBeenCalledWith('wird gesendet', null));
    await waitFor(() => expect(localStorage.getItem('nexus.draft.conv-a')).toBeNull());
    expect(input().value).toBe('');
  });

  it('Edit-Text hat Vorrang und überschreibt den Entwurf nicht', () => {
    const editing = {
      id: 'm1',
      seq: 1,
      clientId: null,
      senderUserId: 'me',
      senderDeviceId: 'd1',
      kind: 'text' as const,
      createdAt: '2026-01-01T10:00:00.000Z',
      editedAt: null,
      body: 'Alter Text',
    };
    const props = makeProps();
    const { rerender } = render(<Composer {...props} />);
    fireEvent.change(input(), { target: { value: 'Entwurf bleibt' } });

    rerender(<Composer {...props} editing={editing} />);
    expect(input().value).toBe('Alter Text');
    expect(localStorage.getItem('nexus.draft.conv-a')).toBe('Entwurf bleibt');

    rerender(<Composer {...props} editing={null} />);
    expect(input().value).toBe('Entwurf bleibt');
  });
});
