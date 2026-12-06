// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  selfTest: vi.fn(),
  repairTasks: vi.fn(),
  repairAndSelfTest: vi.fn(),
  runOpsAction: vi.fn(),
}));

vi.mock('../lib/ipc', () => ipc);

import { SelfTestPanel, selfTestSummary } from './SelfTestPanel';
import type { SelfTestReport } from '../lib/ipc';

function report(overrides: Partial<SelfTestReport> = {}): SelfTestReport {
  return {
    checkedAt: '2026-12-06T00:00:00Z',
    level: 'ok',
    problems: 0,
    warnings: 0,
    items: [
      { id: 'database', level: 'ok', title: 'Datenbank erreichbar', detail: 'readyz bestätigt PostgreSQL', action: null },
      { id: 'local-backup', level: 'ok', title: 'Lokales Backup', detail: '3.0 h alt', action: null },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  ipc.selfTest.mockResolvedValue(report());
  ipc.repairAndSelfTest.mockResolvedValue(report());
  ipc.runOpsAction.mockResolvedValue({
    action: 'backupNow',
    ok: true,
    exitCode: null,
    output: 'Backup erstellt.',
    timedOut: false,
    durationMs: 5,
  });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('SelfTestPanel', () => {
  it('zeigt beim Start sofort die gecachte Ampel ("Alles ok")', async () => {
    render(<SelfTestPanel />);
    await waitFor(() => expect(ipc.selfTest).toHaveBeenCalledWith(false));
    await waitFor(() =>
      expect(screen.getByTestId('selftest-summary').textContent).toContain('Alles ok'),
    );
  });

  it('zählt Probleme und klappt betroffene Einträge automatisch auf', async () => {
    ipc.selfTest.mockResolvedValue(
      report({
        level: 'bad',
        problems: 2,
        items: [
          {
            id: 'local-backup',
            level: 'bad',
            title: 'Lokales Backup',
            detail: 'Letztes lokales Backup 70 h alt',
            action: 'backupNow',
          },
          {
            id: 'cert',
            level: 'bad',
            title: 'TLS-Zertifikat',
            detail: 'läuft in 3 Tagen ab',
            action: 'certRenew',
          },
          { id: 'disk', level: 'ok', title: 'Freier Speicher C:', detail: '120 GB frei', action: null },
        ],
      }),
    );
    render(<SelfTestPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('selftest-summary').textContent).toContain('2 Probleme'),
    );
    expect(screen.getByTestId('selftest-local-backup').getAttribute('data-level')).toBe('bad');
    expect(screen.getByTestId('selftest-cert')).toBeTruthy();
    // Nur Probleme bieten eine Aktion an.
    expect(screen.getByTestId('selftest-action-backupNow')).toBeTruthy();
    expect(screen.queryByTestId('selftest-action-disk')).toBeNull();
  });

  it('„Jetzt prüfen“ lädt frisch und „Details“ klappt die Liste um', async () => {
    render(<SelfTestPanel />);
    await waitFor(() => expect(ipc.selfTest).toHaveBeenCalledWith(false));
    fireEvent.click(screen.getByTestId('selftest-refresh'));
    await waitFor(() => expect(ipc.selfTest).toHaveBeenCalledWith(true));

    fireEvent.click(screen.getByTestId('selftest-toggle'));
    expect(screen.getByTestId('selftest-list')).toBeTruthy();
    fireEvent.click(screen.getByTestId('selftest-toggle'));
    expect(screen.queryByTestId('selftest-list')).toBeNull();
  });

  it('repariert Tasks aus dem Selbsttest heraus', async () => {
    ipc.selfTest.mockResolvedValue(
      report({
        level: 'bad',
        problems: 1,
        items: [
          {
            id: 'tasks',
            level: 'bad',
            title: 'Aufgabenplanung',
            detail: '1 von 6 Tasks fehlerhaft',
            action: 'repairTasks',
          },
        ],
      }),
    );
    render(<SelfTestPanel />);
    await waitFor(() => expect(screen.getByTestId('selftest-action-repairTasks')).toBeTruthy());
    fireEvent.click(screen.getByTestId('selftest-action-repairTasks'));
    await waitFor(() => expect(ipc.repairAndSelfTest).toHaveBeenCalledTimes(1));
  });

  it('startet die passende Wartungsaktion und prüft danach neu', async () => {
    ipc.selfTest.mockResolvedValue(
      report({
        level: 'bad',
        problems: 1,
        items: [
          {
            id: 'local-backup',
            level: 'bad',
            title: 'Lokales Backup',
            detail: 'Letztes lokales Backup 70 h alt',
            action: 'backupNow',
          },
        ],
      }),
    );
    render(<SelfTestPanel />);
    await waitFor(() => expect(screen.getByTestId('selftest-action-backupNow')).toBeTruthy());
    fireEvent.click(screen.getByTestId('selftest-action-backupNow'));
    await waitFor(() => expect(ipc.runOpsAction).toHaveBeenCalledWith('backupNow'));
    await waitFor(() => expect(ipc.selfTest).toHaveBeenCalledWith(true));
  });

  it('meldet Fehler mit Handlungshinweis', async () => {
    ipc.selfTest.mockRejectedValueOnce(new Error('IPC nicht verfügbar.'));
    render(<SelfTestPanel />);
    await waitFor(() => expect(screen.getByTestId('selftest-error')).toBeTruthy());
    expect(screen.getByTestId('selftest-error').textContent).toContain('IPC nicht verfügbar.');
  });
});

describe('selfTestSummary', () => {
  it('übersetzt Zähler in die Ampel-Texte', () => {
    expect(selfTestSummary(null)).toBe('Wird geprüft …');
    expect(selfTestSummary(report())).toBe('Alles ok');
    expect(selfTestSummary(report({ level: 'bad', problems: 3 }))).toBe('3 Probleme');
    expect(selfTestSummary(report({ level: 'bad', problems: 1 }))).toBe('1 Problem');
    expect(selfTestSummary(report({ level: 'warn', warnings: 2 }))).toBe('2 Warnungen');
  });
});
