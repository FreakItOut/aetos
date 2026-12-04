import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useDirectory, type SettablePresence } from '../hooks/useDirectory';
import { Alert, Badge, Button, PresenceDot, Spinner } from '../components/ui';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

const STATUS_OPTIONS: Array<{ value: SettablePresence; labelKey: TranslationKey }> = [
  { value: 'online', labelKey: 'presence.online' },
  { value: 'idle', labelKey: 'presence.idle' },
  { value: 'dnd', labelKey: 'presence.dnd' },
];

const CONNECTION_KEYS: Record<string, TranslationKey> = {
  idle: 'connection.idle',
  connecting: 'connection.connecting',
  open: 'connection.open',
  reconnecting: 'connection.reconnecting',
  closed: 'connection.closed',
};

const PRESENCE_KEYS: Record<string, TranslationKey> = {
  online: 'presence.online',
  idle: 'presence.idle',
  dnd: 'presence.dnd',
  offline: 'presence.offline',
};

export function HomePage(): ReactNode {
  const t = useT();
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
              {t('home.signedInAs')}{' '}
              <span className="text-zinc-200">@{profile?.user.handle}</span>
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
            {(() => {
              const key = CONNECTION_KEYS[socketStatus];
              return key === undefined ? socketStatus : t(key);
            })()}
          </Badge>
          <Link to="/">
            <Button variant="ghost">{t('app.chat')}</Button>
          </Link>
          <Link to="/settings">
            <Button variant="ghost">{t('app.settings')}</Button>
          </Link>
          <Button variant="subtle" onClick={() => void signOut()}>
            {t('app.signOut')}
          </Button>
        </div>
      </header>

      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-zinc-300">
            <PresenceDot status={myPresence} />
            {t('home.yourStatus')}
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
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </section>

      {error ? <Alert>{error}</Alert> : null}

      <section className="card flex-1 p-4">
        <header className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold tracking-wide text-zinc-400 uppercase">
            {t('home.usersCount', { count: users.length })}
          </h2>
          <Button variant="subtle" onClick={() => void reload()} pending={loading}>
            {t('home.refresh')}
          </Button>
        </header>

        {users.length === 0 && !loading ? (
          <div className="py-10 text-center">
            <p className="text-sm text-zinc-400">{t('home.empty.title')}</p>
            <p className="mt-1 text-xs text-zinc-500">{t('home.empty.body')}</p>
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
                {(() => {
                  const key = PRESENCE_KEYS[user.presence.status];
                  return key === undefined ? user.presence.status : t(key);
                })()}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

      <footer className="pb-2 text-center text-xs text-zinc-600">
        {t('home.footer')}
      </footer>
    </div>
  );
}
