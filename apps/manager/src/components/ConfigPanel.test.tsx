// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const ipc = vi.hoisted(() => ({
  effectiveConfig: vi.fn(),
}));

vi.mock('../lib/ipc', () => ipc);

import { ConfigPanel } from './ConfigPanel';
import type { EffectiveConfig } from '../lib/ipc';

const CONFIG: EffectiveConfig = {
  mode: 'native',
  network: 'tailscale',
  listenHost: 'nexus.tailnet.ts.net',
  baseUrl: 'https://nexus.tailnet.ts.net',
  httpPort: 80,
  httpsPort: 443,
  livekitEnabled: true,
  tailscaleHost: 'nexus.tailnet.ts.net',
  dataDir: 'C:\\ProgramData\\Nexus',
  registrationOpen: false,
  domain: null,
  acmeEmail: 'a***@example.com',
  warnings: ['Native-Modus ist experimentell.'],
};

beforeEach(() => {
  ipc.effectiveConfig.mockResolvedValue(CONFIG);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Konfiguration – UI-Zustände', () => {
  it('zeigt die effektive Konfiguration read-only mit Hinweisen', async () => {
    render(<ConfigPanel />);

    const panel = await screen.findByTestId('config-panel');
    expect(panel.textContent).toContain('Native');
    expect(panel.textContent).toContain('Tailscale');
    expect(panel.textContent).toContain('80 / 443');
    expect(panel.textContent).toContain('C:\\ProgramData\\Nexus');
    expect(screen.getByTestId('config-warnings').textContent).toContain(
      'Native-Modus ist experimentell.',
    );
    expect(screen.getByTestId('config-export')).toBeDefined();
    expect(screen.getByTestId('config-copy')).toBeDefined();
  });

  it('zeigt einen Ladezustand vor der Antwort', () => {
    ipc.effectiveConfig.mockReturnValue(new Promise(() => undefined));
    render(<ConfigPanel />);
    expect(screen.getByTestId('config-loading').textContent).toContain('wird geladen');
  });

  it('zeigt einen klaren Fehlerzustand', async () => {
    ipc.effectiveConfig.mockRejectedValueOnce(new Error('Datenordner fehlt'));
    render(<ConfigPanel />);
    const error = await screen.findByTestId('config-error');
    expect(error.textContent).toContain('Datenordner fehlt');
    expect(screen.queryByTestId('config-panel')).toBeNull();
  });

  it('kopiert das redigierte JSON in die Zwischenablage', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<ConfigPanel />);
    await screen.findByTestId('config-panel');

    fireEvent.click(screen.getByTestId('config-copy'));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] as string;
    expect(copied).toContain('"mode": "native"');
    expect(screen.getByTestId('config-notice').textContent).toContain('kopiert');
  });
});
