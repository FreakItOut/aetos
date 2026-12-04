import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  adminStats,
  createUser,
  listUsers,
  resetUserPassword,
  revokeUserSessions,
  subscribeEvent,
  updateUser,
  type AdminStats,
  type AdminUser,
} from '../lib/ipc';
import { formatBytes, formatDate } from '../lib/format';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  ProgressBar,
  StatCard,
  Toggle,
} from '../components/ui';
import { Icon } from '../components/icons';
import { confirmAction, usePreferences } from '../lib/preferences';

const EMPTY_STATS: AdminStats = {
  users: 0,
  disabledUsers: 0,
  conversations: 0,
  messages: 0,
  activeSessions: 0,
  storageBytes: null,
};

function messageOf(cause: unknown, fallback: string): string {
  return `${cause instanceof Error ? cause.message : fallback} Was tun? Prüfe, ob der Server läuft, und versuche es erneut.`;
}

export function UsersPage(): ReactNode {
  const { preferences } = usePreferences();
  const [stats, setStats] = useState<AdminStats>(EMPTY_STATS);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ message: string; percent: number } | null>(null);

  const [creating, setCreating] = useState(false);
  const [newHandle, setNewHandle] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newAdmin, setNewAdmin] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [resetUser, setResetUser] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [resetRevokePasskeys, setResetRevokePasskeys] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const loadStats = useCallback(async (): Promise<void> => {
    try {
      setStats(await adminStats());
    } catch (cause) {
      setError(messageOf(cause, 'Statistik konnte nicht geladen werden.'));
    }
  }, []);

  const loadUsers = useCallback(async (search: string): Promise<void> => {
    setLoading(true);
    try {
      const page = await listUsers(search.trim() === '' ? {} : { query: search.trim() });
      setUsers(page.users);
      setError(null);
    } catch (cause) {
      setError(messageOf(cause, 'Benutzerliste konnte nicht geladen werden.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    void loadUsers(debounced);
  }, [debounced, loadUsers]);

  useEffect(() => {
    return subscribeEvent('admin:progress', (payload) => {
      const value = payload as Partial<{ message: string; percent: number }> | null;
      if (value && typeof value.percent === 'number') {
        setProgress({ message: String(value.message ?? ''), percent: value.percent });
      }
    });
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([loadStats(), loadUsers(debounced)]);
  }, [debounced, loadStats, loadUsers]);

  async function run(id: string, action: () => Promise<unknown>, fallback: string): Promise<void> {
    setPending(id);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(messageOf(cause, fallback));
    } finally {
      setPending(null);
    }
  }

  async function submitCreate(): Promise<void> {
    setCreateError(null);
    if (newHandle.trim() === '') {
      setCreateError('Bitte einen Handle angeben.');
      return;
    }
    if (newPassword.length < 12) {
      setCreateError('Das Passwort muss mindestens 12 Zeichen haben.');
      return;
    }
    setPending('create');
    try {
      await createUser({
        handle: newHandle.trim(),
        password: newPassword,
        ...(newDisplayName.trim() !== '' ? { displayName: newDisplayName.trim() } : {}),
        isAdmin: newAdmin,
      });
      setCreating(false);
      setNewHandle('');
      setNewPassword('');
      setNewDisplayName('');
      setNewAdmin(false);
      await refresh();
    } catch (cause) {
      setCreateError(messageOf(cause, 'Benutzer konnte nicht angelegt werden.'));
    } finally {
      setPending(null);
    }
  }

  async function submitReset(): Promise<void> {
    if (resetUser === null) return;
    setResetError(null);
    if (resetPassword.length < 12) {
      setResetError('Das Passwort muss mindestens 12 Zeichen haben.');
      return;
    }
    if (!confirmAction(preferences, 'Passwort zurücksetzen? Alle Sitzungen werden beendet.')) return;
    setPending(`reset:${resetUser.id}`);
    try {
      await resetUserPassword(resetUser.id, resetPassword, resetRevokePasskeys);
      setResetUser(null);
      setResetPassword('');
      setResetRevokePasskeys(false);
    } catch (cause) {
      setResetError(messageOf(cause, 'Passwort konnte nicht zurückgesetzt werden.'));
    } finally {
      setPending(null);
    }
  }

  function toggleDisabled(user: AdminUser): void {
    const label = user.isDisabled ? 'aktivieren' : 'deaktivieren';
    if (!confirmAction(preferences, `${user.handle} wirklich ${label}?`)) return;
    void run(`disable:${user.id}`, () => updateUser(user.id, { isDisabled: !user.isDisabled }), 'Status konnte nicht geändert werden.');
  }

  function revoke(user: AdminUser): void {
    if (!confirmAction(preferences, `Alle Sitzungen von ${user.handle} widerrufen?`)) return;
    void run(`revoke:${user.id}`, () => revokeUserSessions(user.id), 'Sitzungen konnten nicht widerrufen werden.');
  }

  function toggleAdmin(user: AdminUser): void {
    if (!confirmAction(preferences, `Admin-Rechte von ${user.handle} ändern?`)) return;
    void run(`admin:${user.id}`, () => updateUser(user.id, { isAdmin: !user.isAdmin }), 'Admin-Rechte konnten nicht geändert werden.');
  }

  return (
    <div className="content">
      <PageHeader
        title="Benutzer"
        description="Konten verwalten, Passwörter zurücksetzen, Sitzungen widerrufen."
        actions={
          <Button data-testid="users-create" variant="primary" onClick={() => setCreating((value) => !value)}>
            Benutzer anlegen
          </Button>
        }
      />

      {error !== null ? <Alert>{error}</Alert> : null}
      {progress !== null ? (
        <Card title="Fortschritt" description={progress.message}>
          <ProgressBar percent={progress.percent} />
        </Card>
      ) : null}

      <div className="stat-grid" data-testid="users-stats">
        <StatCard label="Benutzer" value={stats.users.toLocaleString('de-DE')} />
        <StatCard
          label="Deaktiviert"
          value={stats.disabledUsers.toLocaleString('de-DE')}
          tone={stats.disabledUsers > 0 ? 'warn' : 'neutral'}
        />
        <StatCard label="Konversationen" value={stats.conversations.toLocaleString('de-DE')} />
        <StatCard label="Nachrichten" value={stats.messages.toLocaleString('de-DE')} />
        <StatCard
          label="Aktive Sitzungen"
          value={stats.activeSessions.toLocaleString('de-DE')}
          tone={stats.activeSessions > 0 ? 'ok' : 'neutral'}
        />
        {stats.storageBytes !== null ? (
          <StatCard label="Speicher" value={formatBytes(stats.storageBytes)} />
        ) : null}
      </div>

      {creating ? (
        <Card title="Neuer Benutzer" description="Handle und Passwort sind Pflichtfelder.">
          <div className="grid grid-2">
            <Field label="Handle" data-testid="users-new-handle" value={newHandle} onChange={(event) => setNewHandle(event.target.value)} />
            <Field label="Anzeigename (optional)" data-testid="users-new-display" value={newDisplayName} onChange={(event) => setNewDisplayName(event.target.value)} />
          </div>
          <Field
            label="Passwort (min. 12 Zeichen)"
            type="password"
            autoComplete="new-password"
            data-testid="users-new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <Toggle label="Administrator" checked={newAdmin} onChange={setNewAdmin} />
          {createError !== null ? <Alert>{createError}</Alert> : null}
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setCreating(false)}>
              Abbrechen
            </Button>
            <Button data-testid="users-new-submit" variant="primary" pending={pending === 'create'} onClick={() => void submitCreate()}>
              Anlegen
            </Button>
          </div>
        </Card>
      ) : null}

      <Card
        title="Alle Benutzer"
        description={loading ? 'Lade Benutzer …' : 'Konten suchen, Rollen und Status verwalten.'}
      >
        <div style={{ maxWidth: 340 }}>
          <Field
            label="Suchen"
            data-testid="users-search"
            placeholder="Handle oder Name"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {users.length === 0 && !loading ? (
          <EmptyState
            icon={<Icon name="users" />}
            title="Keine Benutzer gefunden."
            description={query.trim() === '' ? 'Sobald sich Konten registrieren, erscheinen sie hier.' : 'Suchbegriff anpassen oder Feld leeren.'}
          />
        ) : (
          <div className="table-wrap">
            <table className="table users-table">
              <thead>
                <tr>
                  <th>Handle</th>
                  <th>Anzeigename</th>
                  <th>Rolle</th>
                  <th>Status</th>
                  <th>Erstellt</th>
                  <th>Zuletzt aktiv</th>
                  <th>Aktionen</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => {
                  const rowPending = pending !== null && pending.endsWith(user.id);
                  return (
                    <tr key={user.id} data-testid={`users-row-${user.handle}`}>
                      <td>
                        <strong>{user.handle}</strong>
                      </td>
                      <td>{user.displayName}</td>
                      <td>
                        <span className={`badge ${user.isAdmin ? '' : 'badge-idle'}`}>
                          {user.isAdmin ? 'Admin' : 'Benutzer'}
                        </span>
                      </td>
                      <td>
                        <span className={`badge ${user.isDisabled ? 'badge-bad' : 'badge-ok'}`}>
                          {user.isDisabled ? 'Deaktiviert' : 'Aktiv'}
                        </span>
                      </td>
                      <td className="muted">{formatDate(user.createdAt)}</td>
                      <td className="muted">{formatDate(user.lastSeenAt)}</td>
                      <td>
                        <div className="row-actions">
                          <Button
                            data-testid={user.isDisabled ? 'user-enable' : 'user-disable'}
                            variant="ghost"
                            disabled={rowPending}
                            onClick={() => toggleDisabled(user)}
                          >
                            {user.isDisabled ? 'Aktivieren' : 'Deaktivieren'}
                          </Button>
                          <Button data-testid="user-reset-password" variant="ghost" disabled={rowPending} onClick={() => setResetUser(user)}>
                            Passwort
                          </Button>
                          <Button data-testid="user-revoke" variant="ghost" disabled={rowPending} onClick={() => revoke(user)}>
                            Sitzungen
                          </Button>
                          <Button data-testid="user-toggle-admin" variant="ghost" disabled={rowPending} onClick={() => toggleAdmin(user)}>
                            {user.isAdmin ? 'Admin entziehen' : 'Admin setzen'}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {resetUser !== null ? (
        <Card
          title={`Passwort zurücksetzen: ${resetUser.handle}`}
          description="Das neue Passwort gilt sofort. Sitzungen werden beendet."
          className="card-danger"
        >
          <Field
            label="Neues Passwort (min. 12 Zeichen)"
            type="password"
            autoComplete="new-password"
            data-testid="user-reset-input"
            value={resetPassword}
            onChange={(event) => setResetPassword(event.target.value)}
          />
          <Toggle
            testId="user-reset-passkeys"
            label="Auch Passkeys entfernen"
            checked={resetRevokePasskeys}
            onChange={setResetRevokePasskeys}
          />
          <Alert tone="warning">
            Beim Zurücksetzen werden alle Sitzungen dieses Benutzers beendet.
          </Alert>
          {resetError !== null ? <Alert>{resetError}</Alert> : null}
          <div className="btn-row">
            <Button variant="ghost" onClick={() => setResetUser(null)}>
              Abbrechen
            </Button>
            <Button data-testid="user-reset-submit" variant="primary" pending={pending === `reset:${resetUser.id}`} onClick={() => void submitReset()}>
              Passwort setzen
            </Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
