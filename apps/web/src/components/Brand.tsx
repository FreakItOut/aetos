import type { ReactNode } from 'react';
import { useT } from '../i18n/I18nProvider';
import { BrandMark } from './icons';

/**
 * Einheitlicher Markenauftritt (Marke + Wortzug, optional Claim).
 * Der Wortzug ist gesperrt, kursiv und fett — bewusst nur hier, nie im Fließtext.
 */
export function BrandLockup({
  size = 32,
  showTagline = false,
  className = '',
  wordmarkClassName = '',
}: {
  size?: number | undefined;
  showTagline?: boolean | undefined;
  className?: string | undefined;
  wordmarkClassName?: string | undefined;
}): ReactNode {
  const t = useT();
  return (
    <div
      data-testid="brand-lockup"
      className={`flex min-w-0 items-center gap-2.5 ${className}`}
    >
      <BrandMark size={size} className="shrink-0" />
      <div className="min-w-0">
        <p className={`nx-wordmark truncate ${wordmarkClassName}`}>{t('brand.name')}</p>
        {showTagline ? (
          <p className="mt-0.5 text-[11px] leading-snug text-nx-muted">{t('brand.tagline')}</p>
        ) : null}
      </div>
    </div>
  );
}
