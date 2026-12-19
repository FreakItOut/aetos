import { useEffect, useState, type ReactNode } from 'react';
import { useT } from '../i18n/I18nProvider';
import { CheckIcon } from './icons';
import {
  SERVER_CHANGED_EVENT,
  isServerConfigured,
} from '../lib/server-url';

export interface OnboardingStepsProps {
  /** Auf welcher Auth-Seite der Stepper steht (Schritt 2 ist der aktuelle). */
  variant: 'login' | 'register';
}

/**
 * Kompakter Erststart-Stepper für Anmelden/Registrieren.
 *
 * Schritt 1 gilt nur als erledigt, wenn eine Server-Adresse konfiguriert ist
 * (gespeicherte Auswahl, Build-Default oder Web same-origin). Schritt 2 ist auf
 * den Auth-Seiten aktiv, Schritt 3 folgt nach der Anmeldung im Chat.
 */
export function OnboardingSteps({ variant }: OnboardingStepsProps): ReactNode {
  const t = useT();
  const [serverConfigured, setServerConfigured] = useState(() => isServerConfigured());

  useEffect(() => {
    function recompute(): void {
      setServerConfigured(isServerConfigured());
    }
    window.addEventListener(SERVER_CHANGED_EVENT, recompute);
    window.addEventListener('storage', recompute);
    return () => {
      window.removeEventListener(SERVER_CHANGED_EVENT, recompute);
      window.removeEventListener('storage', recompute);
    };
  }, []);

  const steps = [
    {
      id: 'server',
      label: serverConfigured ? t('onboarding.steps.server') : t('onboarding.steps.serverPending'),
      state: serverConfigured ? ('done' as const) : ('upcoming' as const),
    },
    {
      id: 'account',
      label:
        variant === 'login'
          ? t('onboarding.steps.accountLogin')
          : t('onboarding.steps.accountRegister'),
      state: 'current' as const,
    },
    {
      id: 'backup',
      label: t('onboarding.steps.backup'),
      state: 'upcoming' as const,
    },
  ];

  return (
    <section
      data-testid="onboarding-steps"
      aria-label={t('onboarding.steps.label')}
      className="rounded-[var(--nx-radius-card)] border border-nx-border bg-nx-surface-2 px-3 py-2.5"
    >
      <ol className="flex flex-col gap-1.5">
        {steps.map((step, index) => {
          const done = step.state === 'done';
          const current = step.state === 'current';
          return (
            <li
              key={step.id}
              data-testid={`onboarding-step-${step.id}`}
              data-state={step.state}
              aria-current={current ? 'step' : undefined}
              className="flex items-center gap-2 text-xs leading-snug"
            >
              <span
                aria-hidden
                className={`grid size-5 shrink-0 place-items-center rounded-full border text-[10px] font-semibold tabular-nums ${
                  done
                    ? 'border-nx-success-border bg-nx-success-soft text-nx-success'
                    : current
                      ? 'border-nx-accent-border bg-nx-accent-soft text-nx-accent'
                      : 'border-nx-border bg-nx-surface text-nx-faint'
                }`}
              >
                {done ? <CheckIcon size={12} /> : index + 1}
              </span>
              <span
                className={`min-w-0 ${done ? 'text-nx-muted' : current ? 'font-medium text-nx-text' : 'text-nx-muted'}`}
              >
                {step.label}
                {done ? (
                  <span className="sr-only"> — {t('onboarding.steps.done')}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
