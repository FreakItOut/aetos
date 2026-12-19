import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { Alert, Button, Card, Input } from '../components/ui';
import { BrandLockup } from '../components/Brand';
import { ServerSettings } from '../components/ServerSettings';
import { OnboardingSteps } from '../components/OnboardingSteps';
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
            {t('login.title')}
          </h1>
          <p className="mt-1 text-sm text-nx-muted">
            {t('login.subtitle', { brand: t('brand.name') })}
          </p>
        </div>

        <Card>
          {mfaToken ? (
            <form onSubmit={(event) => void onSubmitMfa(event)} className="space-y-4">
              <p className="text-sm text-nx-muted">{t('login.mfa.prompt')}</p>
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

        <OnboardingSteps variant="login" />

        <ServerSettings variant="login" />

        <p className="text-center text-sm text-nx-muted">
          {t('login.noAccount')}{' '}
          <Link className="font-medium text-nx-accent hover:brightness-110" to="/register">
            {t('login.register')}
          </Link>
        </p>
      </div>
    </div>
  );
}
