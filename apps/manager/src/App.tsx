import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  getMode,
  nativeProbe,
  probe as probeCommand,
  subscribeEvent,
  type EnvProbe,
  type Mode,
} from './lib/ipc';
import { Alert, Button, Card } from './components/ui';
import { Icon, type IconName } from './components/icons';
import { AppUpdateBanner } from './components/AppUpdateBanner';
import { APP_UPDATE_CARD_ID, AppUpdateProvider } from './lib/appUpdate';
import { usePreferences } from './lib/preferences';
import { playStatusTone } from './lib/sound';
import { Wizard } from './pages/Wizard';
import { Dashboard } from './pages/Dashboard';
import { UsersPage } from './pages/UsersPage';
import { AuditPage } from './pages/AuditPage';
import { BackupsPage } from './pages/BackupsPage';
import { UpdatesPage } from './pages/UpdatesPage';
import { SettingsPage } from './pages/SettingsPage';
import { AboutPage } from './pages/AboutPage';

type Page = 'dashboard' | 'users' | 'audit' | 'backups' | 'updates' | 'settings' | 'about';

const NAV: Array<{ id: Page; label: string; icon: IconName }> = [
  { id: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
  { id: 'users', label: 'Benutzer', icon: 'users' },
  { id: 'audit', label: 'Audit-Log', icon: 'audit' },
  { id: 'backups', label: 'Backups', icon: 'backups' },
  { id: 'updates', label: 'Updates', icon: 'updates' },
  { id: 'settings', label: 'Einstellungen', icon: 'settings' },
  { id: 'about', label: 'Über & Hilfe', icon: 'about' },
];

const MODE_LABELS: Record<Mode, string> = {
  local: 'Lokal',
  lan: 'LAN',
  public: 'Öffentlich',
  tailscale: 'Tailscale',
  native: 'Native',
};

function NavIcon({ name }: { name: IconName }): ReactNode {
  return <Icon name={name} />;
}

export function App(): ReactNode {
  return (
    <AppUpdateProvider>
      <AppShell />
    </AppUpdateProvider>
  );
}

function AppShell(): ReactNode {
  const { preferences } = usePreferences();
  const [env, setEnv] = useState<EnvProbe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState<Page>('dashboard');
  const [mode, setMode] = useState<Mode | null>(null);
  const [nativeRunning, setNativeRunning] = useState(false);
  const [focusUpdateCard, setFocusUpdateCard] = useState(false);
  const previousRunning = useRef<boolean | null>(null);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      setEnv(await probeCommand());
    } catch (cause) {
      setError(
        `${cause instanceof Error ? cause.message : 'Prüfung fehlgeschlagen.'} Was tun? Die App als Administrator starten und erneut versuchen.`,
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return subscribeEvent('stack:changed', () => {
      void probeCommand()
        .then(setEnv)
        .catch(() => undefined);
    });
  }, [refresh]);

  useEffect(() => {
    void getMode()
      .then(setMode)
      .catch(() => setMode(null));
  }, []);

  useEffect(() => {
    if (mode !== 'native') {
      setNativeRunning(false);
      return;
    }
    const refreshNative = (): void => {
      void nativeProbe()
        .then((probe) => setNativeRunning(probe.running))
        .catch(() => undefined);
    };
    refreshNative();
    return subscribeEvent('native:changed', refreshNative);
  }, [mode]);

  // „Details“ im Update-Banner: zur bestehenden Karte in den Einstellungen
  // wechseln, dorthin scrollen und sie für Tastatur/Screenreader fokussieren.
  useEffect(() => {
    if (!focusUpdateCard || page !== 'settings') return;
    const target = document.getElementById(APP_UPDATE_CARD_ID);
    if (target === null) return;
    setFocusUpdateCard(false);
    if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    target.focus();
  }, [focusUpdateCard, page]);

  const running = mode === 'native' ? nativeRunning : (env?.server.running ?? false);

  useEffect(() => {
    if (
      preferences.sounds &&
      previousRunning.current !== null &&
      previousRunning.current !== running
    ) {
      playStatusTone(running ? 'up' : 'down');
    }
    previousRunning.current = running;
  }, [preferences.sounds, running]);

  if (loading && env === null) {
    return (
      <div className="splash">
        <span className="spinner" aria-hidden="true" />
        <p>Server-Umgebung wird geprüft …</p>
      </div>
    );
  }

  if (env === null) {
    return (
      <div className="splash">
        <div className="content">
          <Card title="Prüfung fehlgeschlagen">
            <Alert>{error ?? 'Umgebung konnte nicht geprüft werden.'}</Alert>
            <div className="btn-row">
              <Button onClick={() => void refresh()}>Erneut versuchen</Button>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  if (!env.server.configured) {
    return (
      <main className="main">
        <Wizard probe={env} onDone={() => void refresh()} />
      </main>
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <img className="brand-logo" src="/logo.svg" alt="" width={38} height={38} />
          </span>
          <div className="brand-text">
            <div className="brand-title">Aetos</div>
            <div className="brand-sub">Control Center</div>
          </div>
        </div>
        <nav className="nav" aria-label="Hauptnavigation">
          <span className="nav-label">Navigation</span>
          {NAV.map((item) => (
            <button
              key={item.id}
              type="button"
              className={page === item.id ? 'active' : ''}
              aria-current={page === item.id ? 'page' : undefined}
              onClick={() => setPage(item.id)}
            >
              <span className="nav-icon">
                <NavIcon name={item.icon} />
              </span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-footer">
          <div className="sidebar-status">
            <span className={`lamp ${running ? 'lamp-ok' : 'lamp-idle'}`} aria-hidden="true" />
            <span>{running ? 'Server läuft' : 'Server gestoppt'}</span>
          </div>
          <span className="sidebar-mode">
            {mode !== null ? `Modus: ${MODE_LABELS[mode]}` : 'Modus: wird geprüft'}
          </span>
          <span className="mono sidebar-path" title={env.server.dir}>
            {env.server.dir}
          </span>
        </div>
      </aside>
      <main className="main">
        <AppUpdateBanner
          onOpenDetails={() => {
            setPage('settings');
            setFocusUpdateCard(true);
          }}
        />
        {page === 'dashboard' ? (
          <Dashboard mode={mode} onOpenSettings={() => setPage('settings')} />
        ) : null}
        {page === 'users' ? <UsersPage /> : null}
        {page === 'audit' ? <AuditPage /> : null}
        {page === 'backups' ? <BackupsPage /> : null}
        {page === 'updates' ? <UpdatesPage /> : null}
        {page === 'settings' ? <SettingsPage probe={env} /> : null}
        {page === 'about' ? <AboutPage probe={env} /> : null}
      </main>
    </div>
  );
}
