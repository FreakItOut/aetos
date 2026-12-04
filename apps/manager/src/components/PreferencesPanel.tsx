import type { ReactNode } from 'react';
import { Card, Toggle } from './ui';
import {
  usePreferences,
  type AccentColor,
  type AutoRefreshSeconds,
  type DefaultLogLines,
  type Density,
  type FontScale,
  type ThemeVariant,
} from '../lib/preferences';
import { LOG_LIMITS } from '../lib/logs';

const THEME_OPTIONS: Array<{ value: ThemeVariant; label: string }> = [
  { value: 'graphite', label: 'Graphit (Standard)' },
  { value: 'midnight', label: 'Mitternacht' },
  { value: 'warm', label: 'Warm' },
  { value: 'light', label: 'Hell' },
];

const ACCENT_OPTIONS: Array<{ value: AccentColor; label: string }> = [
  { value: 'signal', label: 'Signalrot (Standard)' },
  { value: 'teal', label: 'Petrol' },
  { value: 'amber', label: 'Amber' },
  { value: 'rose', label: 'Rosé' },
];

const DENSITY_OPTIONS: Array<{ value: Density; label: string }> = [
  { value: 'comfortable', label: 'Komfortabel' },
  { value: 'compact', label: 'Kompakt' },
];

const FONT_OPTIONS: Array<{ value: FontScale; label: string }> = [
  { value: 'small', label: 'Klein' },
  { value: 'normal', label: 'Normal' },
  { value: 'large', label: 'Groß' },
];

const REFRESH_OPTIONS: Array<{ value: AutoRefreshSeconds; label: string }> = [
  { value: 0, label: 'Aus' },
  { value: 15, label: 'Alle 15 Sekunden' },
  { value: 30, label: 'Alle 30 Sekunden' },
  { value: 60, label: 'Jede Minute' },
];

/** Lokale Darstellungs- und Verhaltenseinstellungen. */
export function PreferencesPanel(): ReactNode {
  const { preferences, setPreference, resetPreferences } = usePreferences();

  return (
    <>
      <Card
        title="Darstellung"
        description="Theme, Akzent und Lesbarkeit gelten sofort und werden lokal gespeichert."
        actions={
          <button
            type="button"
            className="btn btn-ghost"
            data-testid="settings-reset"
            onClick={resetPreferences}
          >
            Zurücksetzen
          </button>
        }
      >
        <div className="settings-grid">
          <label className="field">
            <span className="field-label">Theme</span>
            <select
              className="input"
              data-testid="settings-theme"
              value={preferences.theme}
              onChange={(event) => setPreference('theme', event.target.value as ThemeVariant)}
            >
              {THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Akzentfarbe</span>
            <select
              className="input"
              data-testid="settings-accent"
              value={preferences.accent}
              onChange={(event) => setPreference('accent', event.target.value as AccentColor)}
            >
              {ACCENT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Dichte</span>
            <select
              className="input"
              data-testid="settings-density"
              value={preferences.density}
              onChange={(event) => setPreference('density', event.target.value as Density)}
            >
              {DENSITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Schriftgröße</span>
            <select
              className="input"
              data-testid="settings-font-scale"
              value={preferences.fontScale}
              onChange={(event) => setPreference('fontScale', event.target.value as FontScale)}
            >
              {FONT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="settings-toggles">
          <Toggle
            testId="settings-reduce-motion"
            label="Bewegung reduzieren"
            checked={preferences.reduceMotion}
            onChange={(checked) => setPreference('reduceMotion', checked)}
          />
          <Toggle
            testId="settings-high-contrast"
            label="Hoher Kontrast"
            checked={preferences.highContrast}
            onChange={(checked) => setPreference('highContrast', checked)}
          />
        </div>
      </Card>

      <Card
        title="Verhalten"
        description="Bestätigungen, Log-Zeilen und automatische Aktualisierung."
      >
        <div className="settings-toggles">
          <Toggle
            testId="settings-confirm-destructive"
            label="Vor destruktiven Aktionen bestätigen"
            checked={preferences.confirmDestructive}
            onChange={(checked) => setPreference('confirmDestructive', checked)}
          />
          <Toggle
            testId="settings-sounds"
            label="Kurzer Ton bei Statuswechsel"
            checked={preferences.sounds}
            onChange={(checked) => setPreference('sounds', checked)}
          />
        </div>

        <div className="settings-grid">
          <label className="field">
            <span className="field-label">Standard-Zeilenanzahl für Logs</span>
            <select
              className="input"
              data-testid="settings-default-log-lines"
              value={preferences.defaultLogLines}
              onChange={(event) =>
                setPreference('defaultLogLines', Number(event.target.value) as DefaultLogLines)
              }
            >
              {LOG_LIMITS.map((limit) => (
                <option key={limit} value={limit}>
                  {limit} Zeilen
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            <span className="field-label">Auto-Refresh Dashboard/Systemzustand</span>
            <select
              className="input"
              data-testid="settings-auto-refresh"
              value={preferences.autoRefreshSeconds}
              onChange={(event) =>
                setPreference(
                  'autoRefreshSeconds',
                  Number(event.target.value) as AutoRefreshSeconds,
                )
              }
            >
              {REFRESH_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <p className="settings-note">
          Änderungen werden nur auf diesem Gerät gespeichert. Ein Ton wird ausschließlich bei einem
          Wechsel des Server-Status abgespielt.
        </p>
      </Card>
    </>
  );
}
