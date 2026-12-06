// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tauri = vi.hoisted(() => ({
  listen: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/event', () => ({ listen: tauri.listen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauri.invoke }));

import {
  applyServerDeepLink,
  cancelPendingServerLink,
  confirmPendingServerLink,
  getPendingServerLink,
  installServerDeepLinkHandler,
  parseServerDeepLink,
  SERVER_LINK_EVENT,
  type ServerLinkPayload,
} from '../src/lib/deep-link';
import { SERVER_URL_STORAGE_KEY, displayServerUrl } from '../src/lib/server-url';
import { waitForAssertion } from './helpers/timing';

function captureLinkEvent(): { listener: ReturnType<typeof vi.fn>; dispose: () => void } {
  const listener = vi.fn();
  const handler = (event: Event): void => listener(event);
  window.addEventListener(SERVER_LINK_EVENT, handler);
  return {
    listener,
    dispose: () => window.removeEventListener(SERVER_LINK_EVENT, handler),
  };
}

beforeEach(() => {
  cancelPendingServerLink();
  window.localStorage.clear();
  // Der Test asserts `currentUrl` gegen den same-origin-Default. Im Release-Runner
  // ist `VITE_API_URL` gesetzt (Build-Default der Desktop-App) — dann liefert
  // `getServerUrl()` diese URL statt `/api/v1`. Der Test ist damit umgebungs-
  // abhängig, nicht storage-abhängig: hier explizit auf den Testdefault pinnen.
  vi.stubEnv('VITE_API_URL', '');
});

afterEach(() => {
  cancelPendingServerLink();
  window.localStorage.clear();
  vi.unstubAllEnvs();
});

describe('parseServerDeepLink', () => {
  it('liest und normalisiert nexus://server?url=…', () => {
    expect(parseServerDeepLink('nexus://server?url=https%3A%2F%2Fnexus.example.com')).toBe(
      'https://nexus.example.com/api/v1',
    );
    expect(
      parseServerDeepLink('nexus://server?url=https%3A%2F%2Fnexus.example.com%2Fapi%2Fv1'),
    ).toBe('https://nexus.example.com/api/v1');
  });

  it('akzeptiert die Form ohne Doppel-Slash', () => {
    expect(parseServerDeepLink('nexus:server?url=https://nexus.example.com')).toBe(
      'https://nexus.example.com/api/v1',
    );
  });

  it('erlaubt http nur für localhost', () => {
    expect(parseServerDeepLink('nexus://server?url=http%3A%2F%2Flocalhost%3A8080')).toBe(
      'http://localhost:8080/api/v1',
    );
    expect(parseServerDeepLink('nexus://server?url=http%3A%2F%2Fnexus.example.com')).toBeNull();
  });

  it('lehnt fremde Schemes, Aktionen und fehlende URLs ab', () => {
    expect(parseServerDeepLink('https://server?url=https%3A%2F%2Fnexus.example.com')).toBeNull();
    expect(parseServerDeepLink('nexus://other?url=https%3A%2F%2Fnexus.example.com')).toBeNull();
    expect(parseServerDeepLink('nexus://server')).toBeNull();
    expect(parseServerDeepLink('nexus://server?url=kaputt')).toBeNull();
    expect(parseServerDeepLink('kein deep link')).toBeNull();
  });
});

describe('applyServerDeepLink (nur Vorschlag)', () => {
  it('legt die URL als Pending ab und dispatcht nexus:server-link', () => {
    const { listener, dispose } = captureLinkEvent();
    try {
      expect(applyServerDeepLink('nexus://server?url=https%3A%2F%2Fself.example.com')).toBe(true);

      expect(getPendingServerLink()).toEqual({
        currentUrl: displayServerUrl('/api/v1'),
        nextUrl: 'https://self.example.com/api/v1',
      });
      expect(listener).toHaveBeenCalledTimes(1);
      const detail = (listener.mock.calls[0]?.[0] as CustomEvent<ServerLinkPayload>).detail;
      expect(detail).toEqual({
        currentUrl: displayServerUrl('/api/v1'),
        nextUrl: 'https://self.example.com/api/v1',
      });
      expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
    } finally {
      dispose();
    }
  });

  it('akzeptiert bereits normalisierte Event-Payloads', () => {
    expect(applyServerDeepLink('https://self.example.com/api/v1')).toBe(true);
    expect(getPendingServerLink()?.nextUrl).toBe('https://self.example.com/api/v1');
  });

  it('nutzt die aktuell gespeicherte Server-URL als currentUrl', () => {
    window.localStorage.setItem(SERVER_URL_STORAGE_KEY, 'https://current.example.com/api/v1');
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fnext.example.com');
    expect(getPendingServerLink()?.currentUrl).toBe('https://current.example.com/api/v1');
  });

  it('ignoriert ungültige Payloads ohne Event und ohne Änderung', () => {
    const { listener, dispose } = captureLinkEvent();
    try {
      expect(applyServerDeepLink('ftp://nope')).toBe(false);
      expect(getPendingServerLink()).toBeNull();
      expect(listener).not.toHaveBeenCalled();
      expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
    } finally {
      dispose();
    }
  });
});

describe('Bestätigen / Abbrechen', () => {
  it('confirm setzt die URL und lädt neu', () => {
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fself.example.com');
    const setUrl = vi.fn();
    const reload = vi.fn();

    expect(confirmPendingServerLink({ setUrl, reload })).toBe(true);
    expect(setUrl).toHaveBeenCalledWith('https://self.example.com/api/v1');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(getPendingServerLink()).toBeNull();
  });

  it('confirm ohne offenen Vorschlag tut nichts', () => {
    const setUrl = vi.fn();
    const reload = vi.fn();

    expect(confirmPendingServerLink({ setUrl, reload })).toBe(false);
    expect(setUrl).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('cancel verwirft den Vorschlag ohne Speichern/Reload', () => {
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fself.example.com');
    const setUrl = vi.fn();
    const reload = vi.fn();

    cancelPendingServerLink();

    expect(getPendingServerLink()).toBeNull();
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
    expect(confirmPendingServerLink({ setUrl, reload })).toBe(false);
    expect(setUrl).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('installServerDeepLinkHandler', () => {
  beforeEach(() => {
    tauri.listen.mockReset();
    tauri.invoke.mockReset();
    tauri.invoke.mockResolvedValue(null);
  });

  it('legt ein eingehendes Event nur als Pending ab', async () => {
    let handler: ((event: { payload: string }) => void) | null = null;
    const unlisten = vi.fn();
    tauri.listen.mockImplementation(
      async (_event: string, callback: (event: { payload: string }) => void) => {
        handler = callback;
        return unlisten;
      },
    );

    const stop = await installServerDeepLinkHandler();

    expect(tauri.listen).toHaveBeenCalledWith('nexus:server-url', expect.any(Function));
    expect(handler).not.toBeNull();
    handler!({ payload: 'https://self.example.com/api/v1' });

    expect(getPendingServerLink()?.nextUrl).toBe('https://self.example.com/api/v1');
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
    // Laufzeit-Event räumt die Pending-URL der Shell auf (kein Re-Prompt nach Reload).
    await waitForAssertion(() => expect(tauri.invoke).toHaveBeenCalledTimes(2));
    expect(stop).toBe(unlisten);
  });

  it('übernimmt die Pending-URL für den Kaltstart als Vorschlag', async () => {
    tauri.listen.mockResolvedValue(vi.fn());
    tauri.invoke.mockResolvedValue('https://startup.example.com/api/v1');

    await installServerDeepLinkHandler();

    expect(tauri.invoke).toHaveBeenCalledWith('take_pending_server_url');
    expect(getPendingServerLink()?.nextUrl).toBe('https://startup.example.com/api/v1');
    expect(window.localStorage.getItem(SERVER_URL_STORAGE_KEY)).toBeNull();
  });

  it('ignoriert eine ungültige Pending-URL', async () => {
    tauri.listen.mockResolvedValue(vi.fn());
    tauri.invoke.mockResolvedValue('ftp://nope');

    await installServerDeepLinkHandler();

    expect(getPendingServerLink()).toBeNull();
  });
});
