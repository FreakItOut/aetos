import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  getMode,
  nativeProbe,
  probe as probeCommand,
  subscribeEvent,
  type EnvProbe,
  type Mode,
} from './lib/ipc';
import { Alert, Button, Card } from './components/ui';
import { Wizard } from './pages/Wizard';
import { Dashboard } from './pages/Dashboard';
import { UsersPage } from './pages/UsersPage';
import { AuditPage } from './pages/AuditPage';
import { BackupsPage } from './pages/BackupsPage';
import { UpdatesPage } from './pages/UpdatesPage';
import { SettingsPage } from './pages/SettingsPage';
import { AboutPage } from './pages/AboutPage';

type Page = 'dashboard' | 'users' | 'audit' | 'backups' | 'updates' | 'settings' | 'about';

const NAV: Array<{ id: Page; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'users', label: 'Benutzer' },
  { id: 'audit', label: 'Audit-Log' },
  { id: 'backups', label: 'Backups' },
  { id: 'updates', label: 'Updates' },
  { id: 'settings', label: 'Einstellungen' },
  { id: 'about', label: 'Über & Hilfe' },
];

const ICONS: Record<Page, ReactNode> = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  users: (
    <>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </>
  ),
  audit: (
    <>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h8" />
      <path d="M8 9h2" />
    </>
  ),
  backups: (
    <>
      <path d="M21 8v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8" />
      <path d="M1 3h22v5H1z" />
      <path d="M10 12h4" />
    </>
  ),
  updates: (
    <>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 3v6h-6" />
    </>
  ),
  settings: (
    <>
      <path d="M4 21v-7" />
      <path d="M4 10V3" />
      <path d="M12 21v-9" />
      <path d="M12 8V3" />
      <path d="M20 21v-5" />
      <path d="M20 12V3" />
      <path d="M1 14h6" />
      <path d="M9 8h6" />
      <path d="M17 16h6" />
    </>
  ),
  about: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </>
  ),
};

function NavIcon({ page }: { page: Page }): ReactNode {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {ICONS[page]}
    </svg>
  );
}

export function App(): ReactNode {
  const [env, setEnv] = useState<EnvProbe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState<Page>('dashboard');
  const [mode, setMode] = useState<Mode | null>(null);
  const [nativeRunning, setNativeRunning] = useState(false);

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

  const running = mode === 'native' ? nativeRunning : (env?.server.running ?? false);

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
          <span className="brand-mark">N</span>
          <div className="brand-text">
            <div className="brand-title">Nexus Server</div>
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
                <NavIcon page={item.id} />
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
          <span className="mono sidebar-path" title={env.server.dir}>
            {env.server.dir}
          </span>
        </div>
      </aside>
      <main className="main">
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
