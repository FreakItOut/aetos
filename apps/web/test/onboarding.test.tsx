// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import {
  ONBOARDING_STORAGE_KEY,
  beginOnboardingAfterLogin,
  completeOnboarding,
  markOnboardingBackupResolved,
  readOnboardingState,
  resetOnboardingForTests,
  startOnboarding,
} from '../src/lib/onboarding';
import { clearAccountScope, setAccountScope } from '../src/lib/accountScope';
import {
  markKeyBackupCreated,
  readLastKeyBackupForAccount,
  resetSecurityMetaForTests,
} from '../src/lib/securityDashboard';
import { setServerUrl } from '../src/lib/server-url';
import { OnboardingCoach } from '../src/onboarding/OnboardingCoach';
import {
  BACKUP_REMINDER_KEY,
  BACKUP_REMINDER_PENDING,
  BackupReminder,
  markBackupReminderPending,
} from '../src/chat/BackupReminder';

const authMocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  completeMfa: vi.fn(),
  signInWithPasskey: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  reloadProfile: vi.fn(),
}));

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    status: 'unauthenticated',
    profile: null,
    ...authMocks,
  }),
}));

import { LoginPage } from '../src/pages/Login';
import { RegisterPage } from '../src/pages/Register';

function setTauriMarker(name: '__TAURI_INTERNALS__' | '__TAURI__', present: boolean): void {
  const target = window as unknown as Record<string, unknown>;
  if (present) target[name] = {};
  else delete target[name];
}

function renderLogin(): void {
  render(
    <MemoryRouter initialEntries={['/login']}>
      <I18nProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<div data-testid="home" />} />
        </Routes>
      </I18nProvider>
    </MemoryRouter>,
  );
}

function renderRegister(): void {
  render(
    <MemoryRouter initialEntries={['/register']}>
      <I18nProvider>
        <Routes>
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<div data-testid="home" />} />
        </Routes>
      </I18nProvider>
    </MemoryRouter>,
  );
}

function renderCoachWithReminder(options: {
  conversationsReady?: boolean;
  hasConversations?: boolean;
  onOpenNewConversation?: () => void;
} = {}): void {
  const {
    conversationsReady = true,
    hasConversations = false,
    onOpenNewConversation = vi.fn(),
  } = options;
  render(
    <MemoryRouter>
      <I18nProvider>
        <BackupReminder />
        <OnboardingCoach
          conversationsReady={conversationsReady}
          hasConversations={hasConversations}
          onOpenNewConversation={onOpenNewConversation}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
}

function renderCoach(options: {
  conversationsReady?: boolean;
  hasConversations?: boolean;
  onOpenNewConversation?: () => void;
} = {}): void {
  const {
    conversationsReady = true,
    hasConversations = false,
    onOpenNewConversation = vi.fn(),
  } = options;
  render(
    <MemoryRouter>
      <I18nProvider>
        <OnboardingCoach
          conversationsReady={conversationsReady}
          hasConversations={hasConversations}
          onOpenNewConversation={onOpenNewConversation}
        />
      </I18nProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  resetSecurityMetaForTests();
  resetOnboardingForTests();
  clearAccountScope();
  setAccountScope({ server: '/api/v1', userId: 'user-a', handle: 'alice' });
  for (const mock of Object.values(authMocks)) mock.mockReset();
  authMocks.signIn.mockResolvedValue('ok');
  authMocks.signUp.mockResolvedValue(undefined);
  vi.stubEnv('VITE_API_URL', '');
});

afterEach(() => {
  cleanup();
  setTauriMarker('__TAURI_INTERNALS__', false);
  setTauriMarker('__TAURI__', false);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  clearAccountScope();
  resetOnboardingForTests();
  resetSecurityMetaForTests();
  localStorage.clear();
});

describe('Onboarding-Stepper auf den Auth-Seiten', () => {
  it('Login: Web same-origin markiert Schritt 1 als erledigt, Schritt 2 aktiv', () => {
    renderLogin();

    const steps = screen.getByTestId('onboarding-steps');
    expect(steps.getAttribute('aria-label')).toBe('Erste Schritte');
    expect(screen.getByTestId('onboarding-step-server').getAttribute('data-state')).toBe('done');
    expect(screen.getByTestId('onboarding-step-server').textContent).toContain('Server verbunden');
    expect(screen.getByTestId('onboarding-step-account').getAttribute('data-state')).toBe('current');
    expect(screen.getByTestId('onboarding-step-account').getAttribute('aria-current')).toBe('step');
    expect(screen.getByTestId('onboarding-step-account').textContent).toContain('Konto anmelden');
    expect(screen.getByTestId('onboarding-step-backup').getAttribute('data-state')).toBe('upcoming');
    expect(screen.getByTestId('onboarding-step-backup').textContent).toContain(
      'Schlüssel-Backup & loslegen',
    );
  });

  it('Desktop ohne Server-URL: Schritt 1 offen, nach Speichern erledigt', () => {
    setTauriMarker('__TAURI_INTERNALS__', true);
    vi.stubEnv('DEV', false);
    renderLogin();

    expect(screen.getByTestId('onboarding-step-server').getAttribute('data-state')).toBe('upcoming');
    expect(screen.getByTestId('onboarding-step-server').textContent).toContain('Server verbinden');

    act(() => {
      setServerUrl('https://chat.example.com');
    });

    expect(screen.getByTestId('onboarding-step-server').getAttribute('data-state')).toBe('done');
    expect(screen.getByTestId('onboarding-step-server').textContent).toContain('Server verbunden');
  });

  it('Registrieren zeigt denselben Stepper mit „Konto erstellen“', () => {
    renderRegister();

    expect(screen.getByTestId('onboarding-steps')).toBeTruthy();
    expect(screen.getByTestId('onboarding-step-account').textContent).toContain('Konto erstellen');
  });

});

describe('Onboarding nach der ersten Anmeldung', () => {
  it('Erstnutzer sieht den Backup-Hinweis mit CTA zum bestehenden Flow', () => {
    startOnboarding();
    renderCoach();

    const notice = screen.getByTestId('onboarding-backup');
    expect(notice.textContent).toContain('Schlüssel-Backup einrichten');
    expect(screen.getByTestId('onboarding-backup-cta').getAttribute('href')).toBe(
      '/settings?section=security',
    );
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
  });

  it('Schließen des Backup-Hinweises zeigt einmalig die „Alles bereit“-Checkliste', () => {
    startOnboarding();
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    renderCoach();

    fireEvent.click(screen.getByTestId('onboarding-backup-close'));

    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(screen.getByTestId('onboarding-ready').textContent).toContain('Alles bereit');
    expect(readOnboardingState()?.backup).toBe('skipped');
    expect(readOnboardingState()?.completedAt).toBeNull();
    // Die ältere Inline-Erinnerung wird mit aufgelöst.
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).not.toBe(BACKUP_REMINDER_PENDING);
  });

  it('„Später“ und anschließendes „Alles klar“ schließt das Onboarding dauerhaft', () => {
    startOnboarding();
    renderCoach();

    fireEvent.click(screen.getByTestId('onboarding-backup-dismiss'));
    expect(screen.getByTestId('onboarding-ready')).toBeTruthy();

    fireEvent.click(screen.getByTestId('onboarding-ready-dismiss'));
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
    expect(readOnboardingState()?.completedAt).not.toBeNull();

    cleanup();
    renderCoach();
    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
  });

  it('bereits erstelltes Backup löst den Hinweis auf und zeigt die Checkliste', () => {
    startOnboarding();
    renderCoach();
    expect(screen.getByTestId('onboarding-backup')).toBeTruthy();

    act(() => {
      markKeyBackupCreated();
    });

    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(screen.getByTestId('onboarding-ready')).toBeTruthy();
    expect(readOnboardingState()?.backup).toBe('done');
  });

  it('„Neue Konversation“ in der Checkliste öffnet den bestehenden Dialog und schließt ab', () => {
    startOnboarding();
    markOnboardingBackupResolved('skipped');
    const onOpenNewConversation = vi.fn();
    renderCoach({ onOpenNewConversation });

    fireEvent.click(screen.getByTestId('onboarding-ready-new'));

    expect(onOpenNewConversation).toHaveBeenCalledTimes(1);
    expect(readOnboardingState()?.completedAt).not.toBeNull();
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
  });

  it('Bestandsnutzer mit vorhandenen Chats sieht kein Onboarding und wird still abgeschlossen', () => {
    startOnboarding();
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    renderCoach({ hasConversations: true });

    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
    expect(readOnboardingState()?.completedAt).not.toBeNull();
    expect(readOnboardingState()?.backup).toBe('pending');
    // Der Legacy-Schlüssel bleibt für die kompakte Leiste auf pending.
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).toBe(BACKUP_REMINDER_PENDING);
  });

  it('frisch mit vorhandener Konversation: kompakte Backup-Leiste erscheint reaktiv', async () => {
    startOnboarding();
    renderCoachWithReminder({ hasConversations: true });

    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(await screen.findByTestId('backup-reminder')).toBeTruthy();
    expect(screen.getByTestId('backup-reminder-body').className).toContain('line-clamp-2');
    expect(readOnboardingState()?.completedAt).not.toBeNull();
    expect(readOnboardingState()?.backup).toBe('pending');
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).toBe(BACKUP_REMINDER_PENDING);
  });

  it('kompakte Backup-Leiste verschwindet nach Schließen dauerhaft', async () => {
    startOnboarding();
    renderCoachWithReminder({ hasConversations: true });
    await screen.findByTestId('backup-reminder');

    fireEvent.click(screen.getByTestId('backup-reminder-dismiss'));

    expect(screen.queryByTestId('backup-reminder')).toBeNull();
    expect(readOnboardingState()?.backup).toBe('skipped');
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).not.toBe(BACKUP_REMINDER_PENDING);

    cleanup();
    render(
      <MemoryRouter>
        <I18nProvider>
          <BackupReminder />
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('backup-reminder')).toBeNull();
  });

  it('kompakte Backup-Leiste verschwindet nach erstelltem Backup dauerhaft', async () => {
    startOnboarding();
    renderCoachWithReminder({ hasConversations: true });
    await screen.findByTestId('backup-reminder');

    act(() => {
      markKeyBackupCreated();
    });

    expect(screen.queryByTestId('backup-reminder')).toBeNull();
    expect(readOnboardingState()?.backup).toBe('done');

    cleanup();
    render(
      <MemoryRouter>
        <I18nProvider>
          <BackupReminder />
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('backup-reminder')).toBeNull();
  });

  it('zweiter Nutzer sieht nicht die Legacy-Leiste des ersten Nutzers', () => {
    // Nutzer A schließt still ab; seine Legacy-Leiste bleibt pending.
    startOnboarding();
    completeOnboarding();
    markBackupReminderPending();
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).toBe(BACKUP_REMINDER_PENDING);

    // Nutzer B meldet sich auf demselben Browser an.
    setAccountScope({ server: '/api/v1', userId: 'user-b', handle: 'bob' });
    const stateB = beginOnboardingAfterLogin();
    expect(stateB.backup).toBe('pending');

    renderCoachWithReminder();
    expect(screen.getByTestId('onboarding-backup')).toBeTruthy();
    expect(screen.queryByTestId('backup-reminder')).toBeNull();
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).not.toBe(BACKUP_REMINDER_PENDING);
  });

  it('Bestandsnutzer ohne Onboarding-Markierung (bestehende Session) sieht nichts', () => {
    renderCoach();
    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(screen.queryByTestId('onboarding-ready')).toBeNull();
  });

  it('wartet auf geladene Konversationen (kein Aufblitzen vor dem Listenabruf)', () => {
    startOnboarding();
    renderCoach({ conversationsReady: false });
    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
  });

  it('ungültige/ältere Storage-Version wird ignoriert', () => {
    localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({ version: 0, accounts: {} }),
    );
    renderCoach();
    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(readOnboardingState()).toBeNull();
  });

  it('versteckt die ältere BackupReminder-Leiste, solange das Onboarding läuft', () => {
    startOnboarding();
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    render(
      <MemoryRouter>
        <I18nProvider>
          <BackupReminder />
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('backup-reminder')).toBeNull();
  });

  it('versteckt die ältere BackupReminder-Leiste auch nach abgeschlossenem Onboarding', () => {
    startOnboarding();
    markOnboardingBackupResolved('skipped');
    completeOnboarding();
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    render(
      <MemoryRouter>
        <I18nProvider>
          <BackupReminder />
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('backup-reminder')).toBeNull();
  });

  it('beginOnboardingAfterLogin überspringt Nutzer mit vorhandenem Backup', () => {
    markKeyBackupCreated();
    const state = beginOnboardingAfterLogin();
    expect(state.backup).toBe('done');
    expect(state.completedAt).not.toBeNull();
    // Abgeschlossener Zustand bleibt bei erneutem Login unverändert.
    const again = beginOnboardingAfterLogin();
    expect(again).toEqual(state);
  });

  it('trennt Onboarding und Backup-Hinweis pro Konto und Server-Scope', () => {
    // Nutzer A schließt sein Onboarding ab und erstellt ein Backup.
    startOnboarding();
    markKeyBackupCreated();
    completeOnboarding();
    expect(readOnboardingState()?.completedAt).not.toBeNull();
    expect(readLastKeyBackupForAccount()).not.toBeNull();

    // Nutzer B auf demselben Browser: eigener Zustand, kein fremdes Backup.
    setAccountScope({ server: '/api/v1', userId: 'user-b', handle: 'bob' });
    expect(readOnboardingState()).toBeNull();
    expect(readLastKeyBackupForAccount()).toBeNull();
    const stateB = beginOnboardingAfterLogin();
    expect(stateB.backup).toBe('pending');
    expect(stateB.completedAt).toBeNull();

    renderCoach();
    expect(screen.getByTestId('onboarding-backup')).toBeTruthy();

    // Derselbe Nutzer A auf einem anderen Server bekommt ebenfalls ein eigenes Onboarding.
    cleanup();
    setAccountScope({ server: 'https://other.example/api/v1', userId: 'user-a', handle: 'alice' });
    expect(readOnboardingState()).toBeNull();
    expect(readLastKeyBackupForAccount()).toBeNull();
    expect(beginOnboardingAfterLogin().completedAt).toBeNull();
  });

  it('startOnboarding räumt den alten origin-globalen Backup-Reminder-Schlüssel auf', () => {
    localStorage.setItem(BACKUP_REMINDER_KEY, BACKUP_REMINDER_PENDING);
    startOnboarding();
    expect(localStorage.getItem(BACKUP_REMINDER_KEY)).not.toBe(BACKUP_REMINDER_PENDING);
  });

  it('bleibt bei fehlgeschlagenem localStorage-Write stabil (keine Endlosschleife)', async () => {
    markKeyBackupCreated();
    startOnboarding();
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    renderCoach();

    expect(await screen.findByTestId('onboarding-ready')).toBeTruthy();
    expect(screen.queryByTestId('onboarding-backup')).toBeNull();
    expect(setItemSpy.mock.calls.length).toBeLessThanOrEqual(4);
    expect(errorSpy).not.toHaveBeenCalled();

    setItemSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
