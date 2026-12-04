import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { Alert, Button, Card, Input } from '../components/ui';
import { MIN_REGISTRATION_PASSWORD_LENGTH, validateRegistrationPassword } from '../lib/registration';
import { useT } from '../i18n/I18nProvider';

export function RegisterPage(): ReactNode {
  const navigate = useNavigate();
  const t = useT();
  const { signUp } = useAuth();
  const [handle, setHandle] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    const passwordError = validateRegistrationPassword(password, t);
    if (passwordError !== null) {
      setError(passwordError);
      return;
    }
    setPending(true);
    try {
      const trimmedEmail = email.trim();
      await signUp({
        handle: handle.trim(),
        displayName: displayName.trim(),
        ...(trimmedEmail.length > 0 ? { email: trimmedEmail } : {}),
        password,
      });
      navigate('/', { replace: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('register.error'));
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
          <h1 className="text-xl font-semibold tracking-tight">{t('register.title')}</h1>
          <p className="mt-1 text-sm text-zinc-400">
            {t('register.subtitle', { min: MIN_REGISTRATION_PASSWORD_LENGTH })}
          </p>
        </div>

        <Card>
          <form onSubmit={(event) => void onSubmit(event)} className="space-y-4">
            <Input
              label={t('register.handle')}
              value={handle}
              onChange={(event) => setHandle(event.target.value)}
              placeholder="alice"
              autoComplete="username"
              required
              minLength={3}
              maxLength={32}
            />
            <Input
              label={t('register.displayName')}
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Alice"
              required
              maxLength={64}
            />
            <Input
              label={t('register.email')}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
            />
            <Input
              label={t('register.password')}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              required
              minLength={MIN_REGISTRATION_PASSWORD_LENGTH}
              hint={t('register.passwordHint', { min: MIN_REGISTRATION_PASSWORD_LENGTH })}
            />
            {error ? <Alert>{error}</Alert> : null}
            <Button type="submit" pending={pending} className="w-full">
              {t('register.submit')}
            </Button>
          </form>
        </Card>

        <p className="text-center text-sm text-zinc-400">
          {t('register.haveAccount')}{' '}
          <Link className="text-indigo-300 hover:text-indigo-200" to="/login">
            {t('register.login')}
          </Link>
        </p>
      </div>
    </div>
  );
}
