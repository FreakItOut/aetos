// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type * as ServerUrlModule from '../src/lib/server-url';

const serverUrlMocks = vi.hoisted(() => ({
  getServerUrl: vi.fn(() => '/api/v1'),
  getServerUrlSource: vi.fn(() => 'same-origin' as 'stored' | 'build' | 'same-origin'),
  setServerUrl: vi.fn(),
  clearServerUrl: vi.fn(),
}));

vi.mock('../src/lib/server-url', async (importOriginal) => {
  const actual = await importOriginal<typeof ServerUrlModule>();
  return {
    ...actual,
    getServerUrl: serverUrlMocks.getServerUrl,
    getServerUrlSource: serverUrlMocks.getServerUrlSource,
    setServerUrl: serverUrlMocks.setServerUrl,
    clearServerUrl: serverUrlMocks.clearServerUrl,
  };
});

import { ServerSettings } from '../src/components/ServerSettings';

function statusText(): string {
  return screen.getByTestId('server-url-status').textContent ?? '';
}

beforeEach(() => {
  serverUrlMocks.getServerUrl.mockReturnValue('/api/v1');
  serverUrlMocks.getServerUrlSource.mockReturnValue('same-origin');
  serverUrlMocks.setServerUrl.mockReset();
  serverUrlMocks.clearServerUrl.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ServerSettings (Login)', () => {
  it('öffnet das Panel über den „Server"-Link', () => {
    render(<ServerSettings variant="login" onChanged={vi.fn()} />);

    expect(screen.queryByTestId('server-url-input')).toBeNull();
    fireEvent.click(screen.getByTestId('server-url-open'));

    expect(screen.getByTestId('server-url-input')).toBeTruthy();
    expect(screen.getByTestId('server-url-test')).toBeTruthy();
    expect(screen.getByTestId('server-url-save')).toBeTruthy();
    expect(screen.getByTestId('server-url-reset')).toBeTruthy();
  });

  it('meldet einen erfolgreichen Verbindungstest', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    render(<ServerSettings variant="login" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'https://nexus.example.com' },
    });
    fireEvent.click(screen.getByTestId('server-url-test'));

    await waitFor(() => expect(statusText()).toContain('Verbindung erfolgreich (HTTP 200)'));
    expect(fetchMock).toHaveBeenCalledWith(
      'https://nexus.example.com/healthz',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('meldet HTTP-Fehler beim Verbindungstest', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));

    render(<ServerSettings variant="login" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'https://nexus.example.com' },
    });
    fireEvent.click(screen.getByTestId('server-url-test'));

    await waitFor(() => expect(statusText()).toContain('HTTP 503'));
  });

  it('meldet nicht erreichbare Server', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    render(<ServerSettings variant="login" onChanged={vi.fn()} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'https://nexus.example.com' },
    });
    fireEvent.click(screen.getByTestId('server-url-test'));

    await waitFor(() => expect(statusText()).toContain('Server nicht erreichbar'));
  });

  it('speichert eine gültige URL und ruft den Reload-Hook', () => {
    const onChanged = vi.fn();
    render(<ServerSettings variant="login" onChanged={onChanged} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'https://self.example.com/' },
    });
    fireEvent.click(screen.getByTestId('server-url-save'));

    expect(serverUrlMocks.setServerUrl).toHaveBeenCalledWith('https://self.example.com/api/v1');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('zeigt bei ungültiger URL einen Inline-Fehler und speichert nicht', () => {
    const onChanged = vi.fn();
    render(<ServerSettings variant="login" onChanged={onChanged} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.change(screen.getByTestId('server-url-input'), {
      target: { value: 'http://nexus.example.com' },
    });
    fireEvent.click(screen.getByTestId('server-url-save'));

    expect(statusText()).toContain('gültige http(s)-URL');
    expect(serverUrlMocks.setServerUrl).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('setzt auf den Build-Default zurück', () => {
    const onChanged = vi.fn();
    render(<ServerSettings variant="login" onChanged={onChanged} />);
    fireEvent.click(screen.getByTestId('server-url-open'));
    fireEvent.click(screen.getByTestId('server-url-reset'));

    expect(serverUrlMocks.clearServerUrl).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe('ServerSettings (Einstellungen)', () => {
  it('ist direkt sichtbar und warnt vor dem Sitzungsende', () => {
    serverUrlMocks.getServerUrl.mockReturnValue('https://self.example.com/api/v1');
    serverUrlMocks.getServerUrlSource.mockReturnValue('stored');

    render(<ServerSettings variant="settings" onChanged={vi.fn()} />);

    expect(screen.getByTestId('server-url-input')).toBeTruthy();
    expect(screen.getByTestId('server-url-save').textContent).toContain('Server wechseln');
    expect(document.body.textContent).toContain('Sitzung beendet');
    expect(document.body.textContent).toContain('E2EE-Schlüssel');
    expect(screen.getByText('Eigener Server')).toBeTruthy();
  });
});
