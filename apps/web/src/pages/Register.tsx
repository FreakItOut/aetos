import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { Alert, Button, Card, Input } from '../components/ui';
import { BrandLockup } from '../components/Brand';
import { OnboardingSteps } from '../components/OnboardingSteps';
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
    <div className="nx-hex-pattern relative flex min-h-full items-center justify-center overflow-hidden bg-nx-bg px-4 py-10 sm:py-14">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-40 left-1/2 size-96 -translate-x-1/2 rounded-full bg-[var(--nx-accent-soft)] blur-3xl"
      />
      <div className="relative w-full max-w-sm space-y-5">
        <div className="text-center">
          <div className="mb-4 flex justify-center">
            <BrandLockup
              size={54}
              showTagline
              className="text-left"
              wordmarkClassName="text-[20px] tracking-[0.16em]"
            />
          </div>
          <h1 className="text-[24px] font-semibold tracking-tight text-nx-text">
            {t('register.title')}
          </h1>
          <p className="mt-1 text-sm text-nx-muted">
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

        <OnboardingSteps variant="register" />

        <p className="text-center text-sm text-nx-muted">
          {t('register.haveAccount')}{' '}
          <Link className="font-medium text-nx-accent hover:brightness-110" to="/login">
            {t('register.login')}
          </Link>
        </p>
      </div>
    </div>
  );
}
