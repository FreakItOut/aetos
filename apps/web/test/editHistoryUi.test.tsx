// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { EditHistoryDialog } from '../src/chat/EditHistoryDialog';
import { ExportDialog } from '../src/chat/ExportDialog';
import type { ChatMessageView } from '../src/chat/messageModel';

afterEach(cleanup);

const revisions = [
  { body: 'erste Fassung', replacedAt: '2026-12-01T10:00:00.000Z' },
  { body: 'zweite Fassung', replacedAt: '2026-12-01T10:05:00.000Z' },
  { body: 'aktuelle Fassung', replacedAt: '2026-12-01T10:10:00.000Z' },
];

describe('Bearbeitungsverlauf-Dialog', () => {
  it('zeigt Fassungen neueste zuerst und kennzeichnet „nur lokal"', () => {
    render(
      <I18nProvider>
        <EditHistoryDialog
          revisions={revisions}
          currentBody="aktuelle Fassung"
          onClose={() => undefined}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId('edit-history-local-only').textContent).toContain('Nur lokal');
    const versions = screen.getAllByTestId('edit-history-version');
    expect(versions).toHaveLength(3);
    // Neueste zuerst.
    expect(versions[0]!.textContent).toContain('aktuelle Fassung');
    expect(versions[0]!.textContent).toContain('Aktuelle Fassung');
    expect(versions[1]!.textContent).toContain('zweite Fassung');
    expect(versions[2]!.textContent).toContain('erste Fassung');
  });

  it('zeigt einen leeren Zustand', () => {
    render(
      <I18nProvider>
        <EditHistoryDialog revisions={[]} currentBody={undefined} onClose={() => undefined} />
      </I18nProvider>,
    );
    expect(screen.getByText('Für diese Nachricht ist kein Verlauf gespeichert.')).toBeTruthy();
  });
});

function message(id: string, body: string, createdAt: string): ChatMessageView {
  return {
    id,
    seq: 1,
    clientId: null,
    senderUserId: 'u1',
    senderDeviceId: 'd1',
    kind: 'text',
    createdAt,
    editedAt: null,
    body,
  };
}

describe('Export-Dialog', () => {
  it('zeigt den Warnhinweis und exportiert als Download', () => {
    const createObjectURL = vi.fn(() => 'blob:test');
    const revokeObjectURL = vi.fn();
    (URL as unknown as { createObjectURL: typeof createObjectURL }).createObjectURL = createObjectURL;
    (URL as unknown as { revokeObjectURL: typeof revokeObjectURL }).revokeObjectURL = revokeObjectURL;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);

    const onClose = vi.fn();
    render(
      <I18nProvider>
        <ExportDialog
          title="Team"
          conversationId="c1"
          messages={[message('m1', 'Hallo', '2026-12-01T10:00:00.000Z')]}
          members={[{ userId: 'u1', displayName: 'Alice' }]}
          onClose={onClose}
        />
      </I18nProvider>,
    );

    expect(screen.getByTestId('export-warning').textContent).toContain('UNVERSCHLÜSSELT');
    fireEvent.click(screen.getByTestId('export-run'));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);

    click.mockRestore();
  });

  it('meldet einen leeren Zeitraum statt eine leere Datei zu laden', () => {
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <ExportDialog
          title="Team"
          conversationId="c1"
          messages={[message('m1', 'Hallo', '2020-01-01T10:00:00.000Z')]}
          members={[{ userId: 'u1', displayName: 'Alice' }]}
          onClose={onClose}
        />
      </I18nProvider>,
    );

    const from = screen.getByLabelText('Von');
    const to = screen.getByLabelText('Bis');
    fireEvent.change(from, { target: { value: '2026-12-01' } });
    fireEvent.change(to, { target: { value: '2026-12-02' } });
    fireEvent.click(screen.getByTestId('export-run'));

    expect(screen.getByText('Im gewählten Zeitraum gibt es keine Nachrichten.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
