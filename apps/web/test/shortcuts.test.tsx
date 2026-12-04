// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ShortcutsDialog } from '../src/components/ShortcutsDialog';

afterEach(cleanup);

describe('Tastaturkürzel-Dialog', () => {
  it('zeigt Shortcuts und Touch-Hinweis und schließt per Escape', () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog onClose={onClose} />);

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Tastaturkürzel')).toBeTruthy();
    expect(screen.getByText(/Touch-Geräten/)).toBeTruthy();
    expect(screen.getByText('Ctrl/Cmd + K')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('schließt per Button', () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tastaturhilfe schließen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
