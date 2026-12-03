import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { displayServerUrl, getServerUrl, normalizeServerUrl, setServerUrl } from './server-url';

/** Event, das die Tauri-Shell bei `nexus://server?url=…` an die WebView sendet. */
export const SERVER_DEEP_LINK_EVENT = 'nexus:server-url';

/** Tauri-Command mit der beim Start empfangenen URL (falls das Event zu früh kam). */
export const PENDING_SERVER_URL_COMMAND = 'take_pending_server_url';

/** Event an die UI: ein Serverwechsel wartet auf Bestätigung. */
export const SERVER_LINK_EVENT = 'nexus:server-link';

export interface ServerLinkPayload {
  /** Aktuell aktive API-Basis-URL (absolut für die Anzeige). */
  currentUrl: string;
  /** Vorgeschlagene, validierte API-Basis-URL. */
  nextUrl: string;
}

let pendingServerLink: ServerLinkPayload | null = null;

/**
 * Liest `nexus://server?url=<encoded>` und gibt die normalisierte API-URL zurück.
 * `nexus:server?url=…` (ohne `//`) wird ebenfalls akzeptiert.
 */
export function parseServerDeepLink(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'nexus:') return null;

  const host = parsed.hostname;
  const pathAction = parsed.pathname.replace(/^\/+/, '');
  if (host !== 'server' && pathAction !== 'server') return null;

  const target = parsed.searchParams.get('url');
  if (target === null || target.trim() === '') return null;
  return normalizeServerUrl(target);
}

/**
 * Nimmt eine Deep-Link-URL (oder das bereits normalisierte Event-Payload) an,
 * validiert sie und legt sie als **Vorschlag** ab. Es wird nichts gespeichert
 * und nicht neu geladen — die UI muss den Wechsel explizit bestätigen.
 *
 * Liefert `false`, wenn die URL ungültig ist (dann bleibt alles unverändert).
 */
export function applyServerDeepLink(raw: string): boolean {
  const nextUrl = parseServerDeepLink(raw) ?? normalizeServerUrl(raw);
  if (nextUrl === null) return false;

  pendingServerLink = { currentUrl: displayServerUrl(getServerUrl()), nextUrl };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ServerLinkPayload>(SERVER_LINK_EVENT, { detail: pendingServerLink }),
    );
  }
  return true;
}

/** Aktuell wartender Serverwechsel (auch für den Kaltstart-Mount). */
export function getPendingServerLink(): ServerLinkPayload | null {
  return pendingServerLink;
}

/** Verwirft den Vorschlag ohne Änderung. */
export function cancelPendingServerLink(): void {
  pendingServerLink = null;
}

export interface ConfirmServerLinkDeps {
  setUrl?: (url: string) => void;
  reload?: () => void;
}

/**
 * Bestätigt den wartenden Serverwechsel: URL speichern und neu laden.
 * Liefert `false`, wenn kein Vorschlag offen ist.
 */
export function confirmPendingServerLink(deps: ConfirmServerLinkDeps = {}): boolean {
  if (pendingServerLink === null) return false;

  const nextUrl = pendingServerLink.nextUrl;
  pendingServerLink = null;

  (deps.setUrl ?? setServerUrl)(nextUrl);
  const reload = deps.reload ?? (() => window.location.reload());
  reload();
  return true;
}

/**
 * Registriert den Deep-Link-Handler in der Tauri-WebView.
 *
 * Primär kommt die URL als Event `nexus:server-url` von der Rust-Shell. Für den
 * Kaltstart liegt sie zusätzlich als Pending-URL bereit (Event kann vor dem
 * React-Mount eintreffen). In beiden Fällen wird nur der Bestätigungsdialog
 * vorbereitet.
 */
export async function installServerDeepLinkHandler(): Promise<() => void> {
  const unlisten = await listen<string>(SERVER_DEEP_LINK_EVENT, (event) => {
    applyServerDeepLink(String(event.payload));
    // Die Shell hat die URL für den Kaltstart-Fallback gespeichert. Nach der
    // Annahme im laufenden Prozess konsumieren, damit ein späterer Reload sie
    // nicht erneut vorschlägt.
    void invoke(PENDING_SERVER_URL_COMMAND).catch(() => undefined);
  });

  try {
    const pending = await invoke<string | null>(PENDING_SERVER_URL_COMMAND);
    if (pending !== null && pending !== '') {
      applyServerDeepLink(pending);
    }
  } catch {
    // Ältere Shell ohne Command: Event-Pfad genügt.
  }

  return unlisten;
}
