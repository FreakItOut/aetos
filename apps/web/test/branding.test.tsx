// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../src/i18n/I18nProvider';
import { de } from '../src/i18n/messages.de';
import { en } from '../src/i18n/messages.en';
import { DEFAULT_APPEARANCE } from '../src/lib/appearance';

vi.mock('../src/auth/AuthProvider', () => ({
  useAuth: () => ({
    profile: null,
    signIn: vi.fn(),
    completeMfa: vi.fn(),
    signInWithPasskey: vi.fn(),
  }),
}));

import { LoginPage } from '../src/pages/Login';

function readPublic(file: string): string {
  return readFileSync(path.resolve(process.cwd(), 'public', file), 'utf8');
}

function readIndexHtml(): string {
  return readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
}

/** WCAG-2.x-Relativluminanz und Kontrastverhältnis für den Farb-Smoke-Test. */
function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Branding: Manifest und Seitentitel', () => {
  it('Manifest trägt FreakItOut, Claim und Markenfarben', () => {
    const manifest = JSON.parse(readPublic('manifest.webmanifest')) as {
      name: string;
      short_name: string;
      description: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string }>;
    };

    expect(manifest.name).toBe('FreakItOut');
    expect(manifest.short_name).toBe('FreakItOut');
    expect(manifest.description).toBe('Sichere Chats, Dateien und Anrufe');
    expect(manifest.background_color).toBe('#08090c');
    expect(manifest.theme_color).toBe('#c8101f');
    expect(manifest.icons.map((icon) => icon.src)).toEqual(
      expect.arrayContaining([
        '/icon-192.png',
        '/icon-512.png',
        '/icon-maskable-512.png',
        '/icon.svg',
      ]),
    );
  });

  it('index.html setzt Titel, Favicon, Apple-Title und Rot als Default-Akzent', () => {
    const html = readIndexHtml();
    expect(html).toMatch(/<title>FreakItOut<\/title>/);
    expect(html).toContain('name="application-name" content="FreakItOut"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="FreakItOut"');
    expect(html).toContain('rel="icon" href="/favicon.svg"');
    expect(html).toContain('rel="apple-touch-icon" href="/apple-touch-icon.png"');
    expect(html).toContain('data-accent="red"');
  });

  it('Logo-, Voll-Logo- und Favicon-Dateien liegen als SVG vor', () => {
    for (const file of ['logo.svg', 'logo-full.svg', 'favicon.svg']) {
      const svg = readPublic(file);
      expect(svg, file).toContain('<svg');
      expect(svg, file).toContain('FreakItOut');
    }
    expect(readPublic('logo-full.svg')).toContain('FREAKITOUT');
  });
});

describe('Branding: sichtbare UI und i18n', () => {
  it('Login zeigt Marke, Wortzug und Claim', () => {
    render(
      <MemoryRouter>
        <I18nProvider>
          <LoginPage />
        </I18nProvider>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('brand-lockup')).toBeTruthy();
    expect(screen.getByText('FreakItOut')).toBeTruthy();
    expect(screen.getByText('Sichere Chats, Dateien und Anrufe')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Willkommen zurück' })).toBeTruthy();
  });

  it('DE und EN enthalten keinen sichtbaren Nexus-Namen mehr', () => {
    for (const table of [de, en]) {
      for (const [key, value] of Object.entries(table)) {
        expect(value, key).not.toMatch(/\bNexus\b/);
      }
    }
  });

  it('Signalrot ist der Default-Akzent', () => {
    expect(DEFAULT_APPEARANCE.accent).toBe('red');
  });
});

describe('Branding: Kontrast-Smoke (WCAG AA)', () => {
  it('Markenrot bleibt auf hellen und dunklen Flächen lesbar', () => {
    expect(contrast('#c8101f', '#f4f5f7')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#ff5f6b', '#101116')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#ffffff', '#c8101f')).toBeGreaterThanOrEqual(4.5);
    expect(contrast('#08090c', '#ff3344')).toBeGreaterThanOrEqual(4.5);
  });
});
