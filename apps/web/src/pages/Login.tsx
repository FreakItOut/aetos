import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { Alert, Button, Card, Input } from '../components/ui';
import { ServerSettings } from '../components/ServerSettings';
import { useT } from '../i18n/I18nProvider';

export function LoginPage(): ReactNode {
  const navigate = useNavigate();
  const t = useT();
  const { signIn, completeMfa, signInWithPasskey } = useAuth();

  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmitPassword(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const result = await signIn({ handle: handle.trim(), password });
      if (result === 'mfa_required') {
        setMfaToken('pending');
      } else {
        navigate('/', { replace: true });
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('login.error.signIn'));
    } finally {
      setPending(false);
    }
  }

  async function onSubmitMfa(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!mfaToken) return;
    setError(null);
    setPending(true);
    try {
      await completeMfa(mfaToken, code.trim());
      navigate('/', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('login.error.code'));
    } finally {
      setPending(false);
    }
  }

  async function onPasskey(): Promise<void> {
    setError(null);
    setPending(true);
    try {
      const trimmed = handle.trim();
      await signInWithPasskey(trimmed.length > 0 ? trimmed : undefined);
      navigate('/', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('login.error.passkey'));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="relative flex min-h-full items-center justify-center overflow-hidden px-4 py-12">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-32 left-1/2 size-80 -translate-x-1/2 rounded-full bg-indigo-500/10 blur-3xl"
      />
      <div className="relative w-full max-w-sm space-y-6">
        <div className="text-center">
          <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-gradient-to-br from-indigo-500/30 to-indigo-500/10 text-2xl font-bold text-indigo-200 ring-1 ring-indigo-400/20">
            N
          </div>
          <h1 className="text-xl font-semibold tracking-tight">{t('login.title')}</h1>
          <p className="mt-1 text-sm text-zinc-400">{t('login.subtitle')}</p>
        </div>

        <Card>
          {mfaToken ? (
            <form onSubmit={(event) => void onSubmitMfa(event)} className="space-y-4">
              <p className="text-sm text-zinc-300">{t('login.mfa.prompt')}</p>
              <Input
                label={t('login.mfa.code')}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                placeholder={t('login.mfa.placeholder')}
                autoFocus
                autoComplete="one-time-code"
                inputMode="text"
                required
              />
              {error ? <Alert>{error}</Alert> : null}
              <div className="flex gap-2">
                <Button type="submit" pending={pending} className="flex-1">
                  {t('login.mfa.submit')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setMfaToken(null);
                    setCode('');
                    setError(null);
                  }}
                >
                  {t('login.mfa.back')}
                </Button>
              </div>
            </form>
          ) : (
            <form onSubmit={(event) => void onSubmitPassword(event)} className="space-y-4">
              <Input
                label={t('login.handle')}
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
                autoComplete="username"
                placeholder="alice"
                required
              />
              <Input
                label={t('login.password')}
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                required
              />
              {error ? <Alert>{error}</Alert> : null}
              <Button type="submit" pending={pending} className="w-full">
                {t('login.submit')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="w-full"
                disabled={pending}
                onClick={() => void onPasskey()}
              >
                {t('login.passkey')}
              </Button>
            </form>
          )}
        </Card>

        <ServerSettings variant="login" />

        <p className="text-center text-sm text-zinc-400">
          {t('login.noAccount')}{' '}
          <Link className="text-indigo-300 hover:text-indigo-200" to="/register">
            {t('login.register')}
          </Link>
        </p>
      </div>
    </div>
  );
}
