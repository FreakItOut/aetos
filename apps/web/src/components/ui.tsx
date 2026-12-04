import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { useT } from '../i18n/I18nProvider';
import type { TranslationKey } from '../i18n/messages.de';

type ButtonVariant = 'primary' | 'ghost' | 'danger' | 'subtle';

const BUTTON_STYLES: Record<ButtonVariant, string> = {
  primary:
    'bg-indigo-500 text-white shadow-sm shadow-indigo-950/40 hover:bg-indigo-400 active:bg-indigo-500 disabled:bg-indigo-500/40 disabled:text-white/60 disabled:shadow-none',
  ghost: 'border border-white/10 bg-white/5 text-zinc-100 hover:border-white/15 hover:bg-white/10',
  danger:
    'border border-rose-400/20 bg-rose-500/15 text-rose-200 hover:border-rose-400/30 hover:bg-rose-500/25',
  subtle: 'bg-transparent text-zinc-300 hover:bg-white/5 hover:text-zinc-100',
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
      className={`focus-ring inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-medium transition duration-150 disabled:cursor-not-allowed disabled:opacity-70 ${BUTTON_STYLES[variant]} ${className}`}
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
      {label ? (
        <span className="text-[11px] font-semibold tracking-wide text-zinc-400 uppercase">{label}</span>
      ) : null}
      <input
        {...rest}
        className={`focus-ring w-full rounded-lg border border-white/10 bg-zinc-900/80 px-3 py-2 text-sm text-zinc-100 transition-colors placeholder:text-zinc-500 hover:border-white/15 disabled:opacity-60 ${className}`}
      />
      {hint ? <span className="block text-xs text-zinc-500">{hint}</span> : null}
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
    <section className={`card p-5 ${className}`}>
      {title || actions ? (
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            {title ? <h2 className="text-base font-semibold text-zinc-100">{title}</h2> : null}
            {description ? <p className="mt-0.5 text-sm text-zinc-400">{description}</p> : null}
          </div>
          {actions}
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
    error: 'border-rose-400/20 bg-rose-500/10 text-rose-200',
    info: 'border-sky-400/20 bg-sky-500/10 text-sky-200',
    success: 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200',
  } as const;
  return (
    <div role="alert" className={`rounded-lg border px-3 py-2 text-sm leading-relaxed ${tones[tone]}`}>
      {children}
    </div>
  );
}

const PRESENCE_COLORS: Record<string, string> = {
  online: 'bg-emerald-400',
  idle: 'bg-amber-400',
  dnd: 'bg-rose-400',
  offline: 'bg-zinc-600',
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
      title={label}
      aria-label={label}
      className={`inline-block size-2.5 shrink-0 rounded-full ring-2 ring-zinc-900 ${PRESENCE_COLORS[status] ?? 'bg-zinc-600'}`}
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
    neutral: 'bg-white/5 text-zinc-300 border-white/10',
    brand: 'bg-indigo-500/15 text-indigo-200 border-indigo-400/20',
    success: 'bg-emerald-500/15 text-emerald-200 border-emerald-400/20',
  } as const;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${tones[tone]}`}
    >
      {children}
    </span>
  );
}
