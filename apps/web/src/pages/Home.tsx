import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { useDirectory, type SettablePresence } from '../hooks/useDirectory';
import { Alert, Badge, Button, PresenceDot, Spinner } from '../components/ui';
import { NexusMark, UsersIcon } from '../components/icons';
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
    <div className="mx-auto flex min-h-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-6 lg:py-10">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <NexusMark size={40} />
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-nx-text">Nexus</h1>
            <p className="text-sm text-nx-muted">
              {t('home.signedInAs')}{' '}
              <span className="text-nx-text">@{profile?.user.handle}</span>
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

      <section className="nx-card p-[var(--nx-card-pad)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm text-nx-muted">
            <PresenceDot status={myPresence} />
            {t('home.yourStatus')}
          </div>
          <div className="nx-segmented">
            {STATUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setPresence(option.value)}
                aria-pressed={myPresence === option.value}
                className={`nx-segment focus-ring ${
                  myPresence === option.value ? 'is-active' : ''
                }`}
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </section>

      {error ? <Alert>{error}</Alert> : null}

      <section className="nx-card flex-1 p-[var(--nx-card-pad)]">
        <header className="mb-3 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-xs font-semibold tracking-wide text-nx-muted uppercase">
            <UsersIcon size={15} />
            {t('home.usersCount', { count: users.length })}
          </h2>
          <Button variant="subtle" className="px-2.5 py-1 text-xs" onClick={() => void reload()} pending={loading}>
            {t('home.refresh')}
          </Button>
        </header>

        {users.length === 0 && !loading ? (
          <div className="py-10 text-center">
            <div className="mx-auto mb-2 grid size-10 place-items-center rounded-xl border border-nx-border bg-nx-surface-2 text-nx-faint">
              <UsersIcon size={18} />
            </div>
            <p className="text-sm font-medium text-nx-text">{t('home.empty.title')}</p>
            <p className="mt-1 text-xs text-nx-muted">{t('home.empty.body')}</p>
          </div>
        ) : null}

        <ul className="divide-y divide-nx-border">
          {users.map((user) => (
            <li
              key={user.id}
              className="flex items-center justify-between gap-4 rounded-lg px-1 py-3 transition-colors hover:bg-nx-surface-2/60"
            >
              <div className="flex items-center gap-3">
                <div className="grid size-9 place-items-center rounded-full bg-nx-surface-2 text-sm font-semibold text-nx-text ring-1 ring-nx-border">
                  {user.displayName.slice(0, 1).toUpperCase()}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <PresenceDot status={user.presence.status} />
                    <span className="text-sm font-medium text-nx-text">{user.displayName}</span>
                  </div>
                  <span className="text-xs text-nx-muted">@{user.handle}</span>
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

      <footer className="pb-2 text-center text-xs text-nx-faint">
        {t('home.footer')}
      </footer>
    </div>
  );
}
