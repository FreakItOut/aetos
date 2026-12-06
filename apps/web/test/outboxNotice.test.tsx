// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OutboxNotice } from '../src/chat/OutboxNotice';

afterEach(cleanup);

describe('OutboxNotice', () => {
  it('zeigt nichts, wenn keine Nachricht wartet', () => {
    const { container } = render(<OutboxNotice count={0} />);
    expect(container.firstChild).toBeNull();
  });

  it('nennt die Anzahl wartender Nachrichten', () => {
    render(<OutboxNotice count={3} />);
    expect(screen.getByTestId('outbox-banner').textContent).toContain(
      '3 Nachrichten warten auf Verbindung',
    );
  });

  it('nutzt den Singular bei genau einer Nachricht', () => {
    render(<OutboxNotice count={1} />);
    expect(screen.getByTestId('outbox-banner').textContent).toContain(
      '1 Nachricht wartet auf Verbindung',
    );
  });

  it('„Jetzt senden" löst den manuellen Lauf aus und zeigt den Zustand', () => {
    const onSendNow = vi.fn();
    const { rerender } = render(<OutboxNotice count={2} onSendNow={onSendNow} />);

    fireEvent.click(screen.getByTestId('outbox-send-now'));
    expect(onSendNow).toHaveBeenCalledTimes(1);

    rerender(<OutboxNotice count={2} flushing onSendNow={onSendNow} />);
    expect((screen.getByTestId('outbox-send-now') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('outbox-send-now').textContent).toContain('Wird gesendet');
  });

  it('verschwindet nach Erfolg (count 0)', () => {
    const { rerender } = render(<OutboxNotice count={1} />);
    expect(screen.getByTestId('outbox-banner')).toBeTruthy();
    rerender(<OutboxNotice count={0} />);
    expect(screen.queryByTestId('outbox-banner')).toBeNull();
  });

  it('zeigt einen Fehlschlag-Hinweis, wenn alle Versuche aufgebraucht sind', () => {
    const { rerender } = render(<OutboxNotice count={0} failed={1} />);
    expect(screen.getByTestId('outbox-banner').textContent).toContain(
      '1 Nachricht konnte nicht gesendet werden',
    );
    rerender(<OutboxNotice count={0} failed={2} />);
    expect(screen.getByTestId('outbox-banner').textContent).toContain(
      '2 Nachrichten konnten nicht gesendet werden',
    );
  });
});
