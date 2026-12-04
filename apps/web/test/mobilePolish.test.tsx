// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import {
  BACKUP_REMINDER_KEY,
  BACKUP_REMINDER_PENDING,
  BackupReminder,
} from '../src/chat/BackupReminder';
import { MessageItem } from '../src/chat/MessageItem';
import type { ChatMessageView } from '../src/chat/messageModel';

function stubMatchMedia(matches: boolean): void {
  vi.stubGlobal('matchMedia', () => ({
    matches,
    media: '(hover: none), (pointer: coarse)',
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const message: ChatMessageView = {
  id: 'm1',
  seq: 1,
  clientId: null,
  senderUserId: 'me',
  senderDeviceId: 'd1',
  kind: 'text',
  createdAt: '2026-12-04T10:00:00.000Z',
  editedAt: null,
  body: 'Hallo',
  replyToMessageId: null,
};

function renderMessage(overrides: Partial<Parameters<typeof MessageItem>[0]> = {}): void {
  render(
    <MessageItem
      message={message}
      own
      senderName="Alice"
      conversation={null}
      quotedMessage={null}
      reactions={[]}
      onReply={vi.fn()}
      onJumpToMessage={vi.fn()}
      onToggleReaction={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onRetry={vi.fn()}
      {...overrides}
    />,
  );
}

beforeEach(() => {
  localStorage.clear();
  stubMatchMedia(true);
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Backup-Hinweis mobil', () => {
  it('nutzt eine zweizeilige, kompakte Variante mit kurzer Aktion', () => {
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    render(
      <MemoryRouter>
        <I18nProvider>
          <BackupReminder />
        </I18nProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('backup-reminder').className).toContain('py-1.5');
    expect(screen.getByTestId('backup-reminder-body').className).toContain('line-clamp-2');
    expect(screen.getByTestId('backup-reminder-action').textContent).toContain('Sichern');
    expect(screen.getByTestId('backup-reminder-dismiss')).toBeTruthy();
  });
});

describe('Touch-Nachrichtenaktionen', () => {
  it('zeigt nur einen „…“-Trigger und öffnet die Aktionsleiste', async () => {
    const onReply = vi.fn();
    const onDelete = vi.fn();
    renderMessage({ onReply, onDelete });

    await screen.findByText('Hallo');
    expect(screen.queryByTestId('message-action-reply')).toBeNull();
    const trigger = screen.getByTestId('message-actions-trigger');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('message-actions-menu')).toBeTruthy();

    fireEvent.click(screen.getByTestId('message-action-reply'));
    expect(onReply).toHaveBeenCalledWith(message);
    expect(screen.queryByTestId('message-actions-menu')).toBeNull();
  });

  it('schließt bei Escape und Außenklick', () => {
    renderMessage();
    const trigger = screen.getByTestId('message-actions-trigger');

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('message-actions-menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId('message-actions-menu')).toBeNull();
  });

  it('führt Löschen aus dem Menü aus und schließt es', () => {
    const onDelete = vi.fn();
    renderMessage({ onDelete });
    fireEvent.click(screen.getByTestId('message-actions-trigger'));
    fireEvent.click(screen.getByTestId('message-action-delete'));
    expect(onDelete).toHaveBeenCalledWith(message);
    expect(screen.queryByTestId('message-actions-menu')).toBeNull();
  });

  it('bietet Pin im Touch-Menü an', () => {
    const onTogglePin = vi.fn();
    renderMessage({ onTogglePin });
    fireEvent.click(screen.getByTestId('message-actions-trigger'));
    fireEvent.click(screen.getByTestId('message-action-pin'));
    expect(onTogglePin).toHaveBeenCalledWith(message, false);
    expect(screen.queryByTestId('message-actions-menu')).toBeNull();
  });

  it('hält den Fokus im Touch-Menü (Tab-Zyklus)', async () => {
    renderMessage();
    const trigger = screen.getByTestId('message-actions-trigger');
    fireEvent.click(trigger);

    const items = screen.getAllByRole('menuitem');
    const first = items[0]!;
    const last = items[items.length - 1]!;
    await waitFor(() => expect(document.activeElement).toBe(first));

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });

  it('lässt das Desktop-Hover-Verhalten mit Einzelaktionen unverändert', () => {
    stubMatchMedia(false);
    renderMessage();
    expect(screen.queryByTestId('message-actions-trigger')).toBeNull();
    expect(screen.getByTestId('message-action-reply')).toBeTruthy();
    expect(screen.getByTestId('message-action-edit')).toBeTruthy();
    expect(screen.getByTestId('message-action-delete')).toBeTruthy();
  });
});
