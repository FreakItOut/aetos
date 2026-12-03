// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Composer } from '../src/chat/Composer';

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

function pickFile(name = 'notiz.txt'): void {
  const input = screen.getByTestId('message-attach-input') as HTMLInputElement;
  const file = new File(['hallo'], name, { type: 'text/plain' });
  fireEvent.change(input, { target: { files: [file] } });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Composer Anhang-Upload', () => {
  it('zeigt bei Upload-Fehler eine sichtbare Meldung + Retry (kein stiller Abbruch)', async () => {
    const onSendFile = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('Anhang-Upload fehlgeschlagen. Ist der Datei-Speicher (S3/SeaweedFS) konfiguriert?'),
      )
      .mockResolvedValueOnce(undefined);

    render(<Composer {...makeProps({ onSendFile })} />);
    pickFile();

    await waitFor(() =>
      expect(screen.getByText(/Anhang-Upload fehlgeschlagen.*S3\/SeaweedFS/)).toBeTruthy(),
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(onSendFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('message-attach-retry'));
    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('erfolgreicher Upload zeigt keinen Fehler', async () => {
    const onSendFile = vi.fn().mockResolvedValue(undefined);
    render(<Composer {...makeProps({ onSendFile })} />);
    pickFile();
    await waitFor(() => expect(onSendFile).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
