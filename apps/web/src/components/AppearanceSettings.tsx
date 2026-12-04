import { useState, useEffect, type ReactNode } from 'react';
import type { TranslationKey } from '../i18n/messages.de';
import { useT } from '../i18n/I18nProvider';
import { Button, Card } from './ui';
import {
  APPEARANCE_EVENT,
  DEFAULT_APPEARANCE,
  readAppearance,
  resetAppearance,
  updateAppearance,
  type AccentColor,
  type AppearanceSettings as AppearanceConfig,
  type ContrastPreference,
  type Density,
  type FontScale,
  type MotionPreference,
  type ThemeVariant,
} from '../lib/appearance';

interface Choice<T extends string> {
  value: T;
  labelKey: TranslationKey;
  swatch?: string;
}

const THEME_CHOICES = [
  { value: 'graphite', labelKey: 'appearance.theme.graphite', swatch: '#101116' },
  { value: 'light', labelKey: 'appearance.theme.light', swatch: '#ffffff' },
  { value: 'midnight', labelKey: 'appearance.theme.midnight', swatch: '#0b0c11' },
  { value: 'warm', labelKey: 'appearance.theme.warm', swatch: '#1c1813' },
  {
    value: 'system',
    labelKey: 'appearance.theme.system',
    swatch: 'linear-gradient(90deg, #f4f5f7 0 50%, #101116 50% 100%)',
  },
] as const satisfies readonly Choice<ThemeVariant>[];

const ACCENT_CHOICES = [
  { value: 'red', labelKey: 'appearance.accent.red', swatch: '#ef1b2c' },
  { value: 'steel', labelKey: 'appearance.accent.steel', swatch: '#64748b' },
  { value: 'indigo', labelKey: 'appearance.accent.indigo', swatch: '#6366f1' },
  { value: 'violet', labelKey: 'appearance.accent.violet', swatch: '#8b5cf6' },
  { value: 'emerald', labelKey: 'appearance.accent.emerald', swatch: '#10b981' },
  { value: 'amber', labelKey: 'appearance.accent.amber', swatch: '#f59e0b' },
  { value: 'rose', labelKey: 'appearance.accent.rose', swatch: '#f43f5e' },
  { value: 'sky', labelKey: 'appearance.accent.sky', swatch: '#0ea5e9' },
] as const satisfies readonly Choice<AccentColor>[];

const DENSITY_CHOICES = [
  { value: 'comfortable', labelKey: 'appearance.density.comfortable' },
  { value: 'compact', labelKey: 'appearance.density.compact' },
] as const satisfies readonly Choice<Density>[];

const FONT_SCALE_CHOICES = [
  { value: 'small', labelKey: 'appearance.fontScale.small' },
  { value: 'standard', labelKey: 'appearance.fontScale.standard' },
  { value: 'large', labelKey: 'appearance.fontScale.large' },
] as const satisfies readonly Choice<FontScale>[];

const MOTION_CHOICES = [
  { value: 'system', labelKey: 'appearance.motion.system' },
  { value: 'reduce', labelKey: 'appearance.motion.reduce' },
  { value: 'full', labelKey: 'appearance.motion.full' },
] as const satisfies readonly Choice<MotionPreference>[];

const CONTRAST_CHOICES = [
  { value: 'normal', labelKey: 'appearance.contrast.off' },
  { value: 'high', labelKey: 'appearance.contrast.on' },
] as const satisfies readonly Choice<ContrastPreference>[];

function ChoiceGroup<T extends string>({
  label,
  description,
  options,
  value,
  onSelect,
  testIdPrefix,
  withSwatch = false,
  withPreview = false,
  columns = false,
}: {
  label: string;
  description?: string | undefined;
  options: readonly Choice<T>[];
  value: T;
  onSelect: (value: T) => void;
  testIdPrefix: string;
  withSwatch?: boolean | undefined;
  withPreview?: boolean | undefined;
  columns?: boolean | undefined;
}): ReactNode {
  const t = useT();
  return (
    <div className="space-y-2">
      <div>
        <p className="text-[13px] font-semibold text-nx-text">{label}</p>
        {description ? <p className="text-xs leading-relaxed text-nx-muted">{description}</p> : null}
      </div>
      <div
        role="group"
        aria-label={label}
        className={`flex flex-wrap gap-2 ${columns ? 'sm:grid sm:grid-cols-3' : ''}`}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              data-testid={`${testIdPrefix}-${option.value}`}
              aria-pressed={active}
              onClick={() => onSelect(option.value)}
              className={`nx-choice focus-ring ${active ? 'is-active' : ''} ${
                withPreview ? 'flex-1 flex-col items-stretch gap-2 sm:min-w-0' : ''
              }`}
            >
              {withPreview ? (
                <span
                  aria-hidden
                  className="flex h-9 w-full items-center gap-1.5 rounded-md border border-nx-border px-2"
                  style={{ background: option.swatch ?? 'transparent' }}
                >
                  <span className="size-2 rounded-full bg-[var(--nx-accent-solid)]" />
                  <span
                    className="h-1.5 flex-1 rounded-full"
                    style={{ backgroundColor: 'rgba(128, 128, 128, 0.45)' }}
                  />
                  <span
                    className="h-1.5 w-5 rounded-full"
                    style={{ backgroundColor: 'rgba(128, 128, 128, 0.3)' }}
                  />
                </span>
              ) : null}
              <span className={`flex items-center gap-2 ${withPreview ? 'w-full' : ''}`}>
                {withSwatch && option.swatch ? (
                  <span
                    aria-hidden
                    className="nx-swatch"
                    style={{ backgroundColor: option.swatch }}
                  />
                ) : null}
                <span className="truncate">{t(option.labelKey)}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Darstellungs-Sektion: alle Werte wirken sofort über CSS-Tokens und werden
 * in localStorage persistiert. Kein Reload nötig.
 */
export function AppearanceSettings(): ReactNode {
  const t = useT();
  const [settings, setSettings] = useState<AppearanceConfig>(() => readAppearance());
  const [notice, setNotice] = useState<string | null>(null);

  // Änderungen von außen (z. B. „Daten → Darstellung zurücksetzen") spiegeln.
  useEffect(() => {
    const sync = (): void => setSettings(readAppearance());
    window.addEventListener(APPEARANCE_EVENT, sync);
    return () => window.removeEventListener(APPEARANCE_EVENT, sync);
  }, []);

  function update(patch: Partial<AppearanceConfig>): void {
    setSettings(updateAppearance(patch));
    setNotice(null);
  }

  function reset(): void {
    setSettings(resetAppearance());
    setNotice(t('appearance.resetDone'));
  }

  return (
    <Card
      title={t('appearance.title')}
      description={t('appearance.description')}
      actions={
        <Button
          variant="ghost"
          data-testid="appearance-reset"
          className="px-3 py-1.5 text-xs"
          onClick={reset}
        >
          {t('appearance.reset')}
        </Button>
      }
    >
      <div data-testid="appearance-settings" className="space-y-5">
        <ChoiceGroup
          label={t('appearance.theme.title')}
          description={t('appearance.theme.description')}
          options={THEME_CHOICES}
          value={settings.theme}
          onSelect={(theme) => update({ theme })}
          testIdPrefix="appearance-theme"
          withPreview
          columns
        />

        <hr className="nx-divider" />

        <ChoiceGroup
          label={t('appearance.accent.title')}
          description={t('appearance.accent.description')}
          options={ACCENT_CHOICES}
          value={settings.accent}
          onSelect={(accent) => update({ accent })}
          testIdPrefix="appearance-accent"
          withSwatch
        />

        <hr className="nx-divider" />

        <div className="grid gap-5 sm:grid-cols-2">
          <ChoiceGroup
            label={t('appearance.density.title')}
            description={t('appearance.density.description')}
            options={DENSITY_CHOICES}
            value={settings.density}
            onSelect={(density) => update({ density })}
            testIdPrefix="appearance-density"
          />
          <ChoiceGroup
            label={t('appearance.fontScale.title')}
            description={t('appearance.fontScale.description')}
            options={FONT_SCALE_CHOICES}
            value={settings.fontScale}
            onSelect={(fontScale) => update({ fontScale })}
            testIdPrefix="appearance-fontscale"
          />
        </div>

        <hr className="nx-divider" />

        <div className="grid gap-5 sm:grid-cols-2">
          <ChoiceGroup
            label={t('appearance.motion.title')}
            description={t('appearance.motion.description')}
            options={MOTION_CHOICES}
            value={settings.motion}
            onSelect={(motion) => update({ motion })}
            testIdPrefix="appearance-motion"
          />
          <ChoiceGroup
            label={t('appearance.contrast.title')}
            description={t('appearance.contrast.description')}
            options={CONTRAST_CHOICES}
            value={settings.contrast}
            onSelect={(contrast) => update({ contrast })}
            testIdPrefix="appearance-contrast"
          />
        </div>

        {notice ? (
          <p role="status" aria-live="polite" className="text-xs text-nx-muted">
            {notice}
          </p>
        ) : null}
      </div>
    </Card>
  );
}

/** Nur für Tests/andere Aufrufer: aktueller Default. */
export const APPEARANCE_DEFAULTS = DEFAULT_APPEARANCE;

export type { AppearanceConfig };
