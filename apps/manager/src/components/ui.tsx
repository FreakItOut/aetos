import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from 'react';
import { Icon } from './icons';

export function PageHeader({
  title,
  description,
  eyebrow,
  actions,
}: {
  title: string;
  description?: string | undefined;
  eyebrow?: string | undefined;
  actions?: ReactNode;
}): ReactNode {
  return (
    <header className="topbar">
      <div>
        {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
        <h1 className="page-title">{title}</h1>
        {description ? <p className="muted">{description}</p> : null}
      </div>
      {actions ? <div className="topbar-actions">{actions}</div> : null}
    </header>
  );
}

export function Card({
  title,
  description,
  actions,
  children,
  className = '',
  id,
  tabIndex,
}: {
  title?: string | undefined;
  description?: string | undefined;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string | undefined;
  tabIndex?: number | undefined;
}): ReactNode {
  return (
    <section id={id} tabIndex={tabIndex} className={`card ${className}`}>
      {title !== undefined || description !== undefined || actions !== undefined ? (
        <header className="card-header">
          <div className="card-heading">
            {title ? <h2 className="card-title">{title}</h2> : null}
            {description ? <p className="card-description">{description}</p> : null}
          </div>
          {actions ? <div className="card-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className="card-body">{children}</div>
    </section>
  );
}

export function StatCard({
  label,
  value,
  hint,
  tone = 'neutral',
  testId,
}: {
  label: string;
  value: ReactNode;
  hint?: string | undefined;
  tone?: 'neutral' | 'ok' | 'warn' | 'bad' | undefined;
  testId?: string | undefined;
}): ReactNode {
  return (
    <div className={`stat-card stat-${tone}`} data-testid={testId}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
      {hint ? <span className="stat-hint">{hint}</span> : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  icon,
  children,
}: {
  title: string;
  description?: string | undefined;
  icon?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        {icon ?? <Icon name="inbox" />}
      </span>
      <p className="empty-title">{title}</p>
      {description ? <p className="empty-description">{description}</p> : null}
      {children}
    </div>
  );
}

export function Button({
  variant = 'primary',
  pending = false,
  children,
  className = '',
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | undefined;
  pending?: boolean | undefined;
}): ReactNode {
  return (
    <button
      {...rest}
      disabled={disabled === true || pending}
      aria-busy={pending || undefined}
      className={`btn btn-${variant} ${className}`}
      type={rest.type ?? 'button'}
    >
      {pending ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Alert({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'info' | 'success' | 'warning' | undefined;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      className={`alert alert-${tone}`}
      role={tone === 'error' || tone === 'warning' ? 'alert' : 'status'}
    >
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  ...rest
}: InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}): ReactNode {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input {...rest} className={`input ${error ? 'input-error' : ''}`} />
      {hint ? <span className="field-hint">{hint}</span> : null}
      {error ? <span className="field-error">{error}</span> : null}
    </label>
  );
}

export function Toggle({
  label,
  checked,
  onChange,
  testId,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  testId?: string | undefined;
}): ReactNode {
  return (
    <label className="toggle">
      <input
        className="toggle-input"
        type="checkbox"
        checked={checked}
        data-testid={testId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-label">{label}</span>
    </label>
  );
}

export type Lamp = 'ok' | 'warn' | 'bad' | 'idle';

export function LampDot({ lamp }: { lamp: Lamp }): ReactNode {
  return <span className={`lamp lamp-${lamp}`} aria-hidden="true" />;
}

export function StatusRow({
  label,
  lamp,
  detail,
  testId,
}: {
  label: string;
  lamp: Lamp;
  detail: string;
  testId?: string | undefined;
}): ReactNode {
  return (
    <div className="status-row" data-testid={testId} data-lamp={lamp} title={detail}>
      <LampDot lamp={lamp} />
      <span className="status-label">{label}</span>
      <span className="status-detail">{detail}</span>
    </div>
  );
}

export function ProgressBar({ percent }: { percent: number }): ReactNode {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div className="progress" role="progressbar" aria-valuenow={clamped} aria-valuemin={0} aria-valuemax={100}>
      <div className="progress-fill" style={{ width: `${clamped}%` }} />
    </div>
  );
}

export function StepHeader({ step, title, subtitle }: { step: number; title: string; subtitle: string }): ReactNode {
  return (
    <header className="step-header">
      <p className="eyebrow">Schritt {step} von 5</p>
      <h1>{title}</h1>
      <p className="muted">{subtitle}</p>
      <div className="stepper" aria-hidden="true">
        {Array.from({ length: 6 }, (_, index) => (
          <span
            key={index}
            className={index < step ? 'done' : index === step ? 'current' : ''}
          />
        ))}
      </div>
    </header>
  );
}
