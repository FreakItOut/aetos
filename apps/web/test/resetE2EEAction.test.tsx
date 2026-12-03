// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ResetE2EEAction } from '../src/e2ee/ResetE2EEAction';

afterEach(cleanup);

describe('ResetE2EEAction', () => {
  it('verlangt das Bestätigungswort und ruft dann onReset', async () => {
    const onReset = vi.fn().mockResolvedValue(undefined);
    render(<ResetE2EEAction onReset={onReset} />);

    fireEvent.click(screen.getByRole('button', { name: 'Lokale E2EE-Daten zurücksetzen' }));

    const confirmButton = screen.getByRole('button', { name: 'Endgültig zurücksetzen' }) as HTMLButtonElement;
    expect(confirmButton.disabled).toBe(true);

    const input = screen.getByPlaceholderText('ZURÜCKSETZEN');
    fireEvent.change(input, { target: { value: 'ZURÜCKSETZEN' } });
    expect(confirmButton.disabled).toBe(false);

    fireEvent.click(confirmButton);
    await waitFor(() => expect(onReset).toHaveBeenCalledTimes(1));
  });

  it('Abbrechen schließt die Bestätigung ohne Reset', () => {
    const onReset = vi.fn();
    render(<ResetE2EEAction onReset={onReset} />);

    fireEvent.click(screen.getByRole('button', { name: 'Lokale E2EE-Daten zurücksetzen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    expect(onReset).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Lokale E2EE-Daten zurücksetzen' })).toBeTruthy();
  });

  it('zeigt Fehler, wenn onReset wirft', async () => {
    const onReset = vi.fn().mockRejectedValue(new Error('IndexedDB ist blockiert'));
    render(<ResetE2EEAction onReset={onReset} />);

    fireEvent.click(screen.getByRole('button', { name: 'Lokale E2EE-Daten zurücksetzen' }));
    fireEvent.change(screen.getByPlaceholderText('ZURÜCKSETZEN'), { target: { value: 'ZURÜCKSETZEN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Endgültig zurücksetzen' }));

    await waitFor(() => expect(screen.getByText('IndexedDB ist blockiert')).toBeTruthy());
  });
});
