import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useDirectory, type SettablePresence } from '../hooks/useDirectory';
import { Alert, Badge, Button, PresenceDot, Spinner } from '../components/ui';

const STATUS_OPTIONS: Array<{ value: SettablePresence; label: string }> = [
  { value: 'online', label: 'Online' },
  { value: 'idle', label: 'Abwesend' },
  { value: 'dnd', label: 'Nicht stören' },
];

const CONNECTION_LABELS: Record<string, string> = {
  idle: 'Verbindung wird aufgebaut …',
  connecting: 'Verbinde …',
  open: 'Live',
  reconnecting: 'Neuverbindung …',
  closed: 'Getrennt',
};

export function HomePage(): ReactNode {
  const { profile, signOut } = useAuth();
  const { users, socketStatus, myPresence, setPresence, loading, error, reload } =
    useDirectory(true);

  return (
    <div className="mx-auto flex min-h-full max-w-4xl flex-col gap-6 px-4 py-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-indigo-500/30 to-indigo-500/10 text-lg font-bold text-indigo-200 ring-1 ring-indigo-400/20">
            N
          </div>
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Nexus</h1>
            <p className="text-sm text-zinc-400">
              Angemeldet als <span className="text-zinc-200">@{profile?.user.handle}</span>
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={socketStatus === 'open' ? 'success' : 'neutral'}>
            {socketStatus === 'open' ? (
              <span className="inline-block size-1.5 rounded-full bg-emerald-400" />
            ) : (
              <Spinner />
            )}
            {CONNECTION_LABELS[socketStatus] ?? socketStatus}
          </Badge>
          <Link to="/">
            <Button variant="ghost">Chat</Button>
          </Link>
          <Link to="/settings">
            <Button variant="ghost">Einstellungen</Button>
          </Link>
          <Button variant="subtle" onClick={() => void signOut()}>
            Abmelden
          </Button>
        </div>
      </header>

      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-zinc-300">
            <PresenceDot status={myPresence} />
            Dein Status
          </div>
          <div className="flex gap-1 rounded-lg bg-white/5 p-1">
            {STATUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setPresence(option.value)}
                className={`focus-ring rounded-md px-3 py-1.5 text-xs font-medium transition ${
                  myPresence === option.value
                    ? 'bg-indigo-500 text-white'
                    : 'text-zinc-300 hover:bg-white/5'
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {error ? <Alert>{error}</Alert> : null}

      <section className="card flex-1 p-4">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-wide text-zinc-400 uppercase">
            Nutzer ({users.length})
          </h2>
          <Button variant="subtle" onClick={() => void reload()} pending={loading}>
            Aktualisieren
          </Button>
        </header>

        {users.length === 0 && !loading ? (
          <div className="py-10 text-center">
            <p className="text-sm text-zinc-400">Noch keine weiteren Nutzer</p>
            <p className="mt-1 text-xs text-zinc-500">Sobald sich jemand registriert, erscheint die Person hier live.</p>
          </div>
        ) : null}

        <ul className="divide-y divide-white/5">
          {users.map((user) => (
            <li key={user.id} className="flex items-center justify-between gap-4 rounded-lg px-1 py-3 hover:bg-white/[0.02]">
              <div className="flex items-center gap-3">
                <div className="grid size-9 place-items-center rounded-full bg-white/5 text-sm font-semibold text-zinc-300 ring-1 ring-white/5">
                  {user.displayName.slice(0, 1).toUpperCase()}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <PresenceDot status={user.presence.status} />
                    <span className="text-sm font-medium text-zinc-100">{user.displayName}</span>
                  </div>
                  <span className="text-xs text-zinc-500">@{user.handle}</span>
                </div>
              </div>
              <Badge tone={user.presence.status === 'online' ? 'success' : 'neutral'}>
                {user.presence.status === 'online'
                  ? 'Online'
                  : user.presence.status === 'idle'
                    ? 'Abwesend'
                    : user.presence.status === 'dnd'
                      ? 'Nicht stören'
                      : 'Offline'}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

      <footer className="pb-2 text-center text-xs text-zinc-600">
        Nexus · Ende-zu-Ende-verschlüsselte Kommunikation
      </footer>
    </div>
  );
}
