import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

type ButtonVariant = 'primary' | 'ghost' | 'danger' | 'subtle';

const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary: 'nx-btn-primary',
  ghost: 'nx-btn-ghost',
  danger: 'nx-btn-danger',
  subtle: 'nx-btn-subtle',
};

export function Button({
  variant = 'primary',
  className = '',
  pending = false,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant | undefined;
  pending?: boolean | undefined;
}): ReactNode {
  return (
    <button
      {...rest}
      disabled={rest.disabled === true || pending}
      aria-busy={pending || undefined}
      className={`nx-btn focus-ring ${BUTTON_STYLES[variant]} ${className}`}
    >
      {pending ? <Spinner /> : null}
      {children}
    </button>
  );
}

export function Spinner(): ReactNode {
  return (
    <span
      aria-hidden
      className="inline-block size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
    />
  );
}

export function Input({
  label,
  hint,
  className = '',
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label?: string | undefined;
  hint?: string | undefined;
}): ReactNode {
  return (
    <label className="block space-y-1.5">
      {label ? <span className="nx-label">{label}</span> : null}
      <input {...rest} className={`nx-input focus-ring ${className}`} />
      {hint ? <span className="nx-hint">{hint}</span> : null}
    </label>
  );
}

export function Card({
  title,
  description,
  actions,
  children,
  className = '',
}: {
  title?: string | undefined;
  description?: string | undefined;
  actions?: ReactNode;
  children: ReactNode;
  className?: string | undefined;
}): ReactNode {
  return (
    <section className={`nx-card p-[var(--nx-card-pad)] ${className}`}>
      {title || actions ? (
        <header className="mb-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[15px] leading-snug font-semibold text-nx-text">{title}</h2>
            ) : null}
            {description ? (
              <p className="mt-1 text-[13px] leading-relaxed text-nx-muted">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="shrink-0">{actions}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Alert({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'info' | 'success' | undefined;
  children: ReactNode;
}): ReactNode {
  const tones = {
    error: 'nx-alert-error',
    info: 'nx-alert-info',
    success: 'nx-alert-success',
  } as const;
  return (
    <div role="alert" className={`nx-alert ${tones[tone]}`}>
      {children}
    </div>
  );
}

const PRESENCE_COLORS: Record<string, string> = {
  online: 'bg-nx-success',
  idle: 'bg-nx-warning',
  dnd: 'bg-nx-danger',
  offline: 'bg-[var(--nx-faint)]',
};

const PRESENCE_LABEL_KEYS: Record<string, TranslationKey> = {
  online: 'presence.online',
  idle: 'presence.idle',
  dnd: 'presence.dnd',
  offline: 'presence.offline',
};

export function PresenceDot({ status }: { status: string }): ReactNode {
  const t = useT();
  const labelKey = PRESENCE_LABEL_KEYS[status];
  const label = labelKey === undefined ? status : t(labelKey);
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      className={`inline-block size-2.5 shrink-0 rounded-full ring-2 ring-[var(--nx-surface)] ${PRESENCE_COLORS[status] ?? 'bg-[var(--nx-faint)]'}`}
    />
  );
}

export function Badge({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'brand' | 'success' | undefined;
}): ReactNode {
  const tones = {
    neutral: '',
    brand: 'nx-badge-brand',
    success: 'nx-badge-success',
  } as const;
  return <span className={`nx-badge ${tones[tone]}`}>{children}</span>;
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  testId,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string | undefined;
  disabled?: boolean | undefined;
  testId?: string | undefined;
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={description === undefined ? label : undefined}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="focus-ring flex min-h-[44px] w-full items-center justify-between gap-4 rounded-[var(--nx-radius-control)] border border-nx-border bg-nx-surface-2 px-3 py-2 text-left transition-colors hover:border-nx-border-strong disabled:cursor-not-allowed disabled:opacity-55"
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-nx-text">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-xs leading-relaxed text-nx-muted">{description}</span>
        ) : null}
      </span>
      <span
        aria-hidden
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-[var(--nx-accent-border)] bg-[var(--nx-accent-solid)]'
            : 'border-nx-border bg-nx-switch-off'
        }`}
      >
        <span
          className={`absolute top-0.5 size-4 rounded-full bg-nx-switch-knob shadow-sm transition-transform ${
            checked ? 'translate-x-[1.5rem]' : 'translate-x-0.5'
          }`}
        />
      </span>
    </button>
  );
}
