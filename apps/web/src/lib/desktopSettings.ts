/**
 * Desktop-only Einstellungen (Tray, Autostart).
 *
 * Die Tauri-Commands liegen in `apps/desktop/src-tauri/src/lib.rs`. Im Browser
 * darf nichts davon aufgerufen werden; die Settings-UI blendet die Sektion über
 * [`isDesktopClient`] aus.
 */

export interface DesktopSettings {
  /** X/Alt+F4 blendet das Fenster in den Tray aus. */
  closeToTray: boolean;
  /** Start ohne sichtbares Fenster (Tray bleibt aktiv). */
  startMinimized: boolean;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  closeToTray: true,
  startMinimized: false,
};

/**
 * Tauri injiziert `__TAURI_INTERNALS__` in die WebView. Bewusst dieselbe
 * Erkennung wie `isTauriRuntime`, hier lokal gehalten, damit die
 * Desktop-Sektion unabhängig von der übrigen Client-Modul-Mockerei testbar ist.
 */
export function isDesktopClient(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function normalizeDesktopSettings(value: unknown): DesktopSettings {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return {
    closeToTray:
      typeof record.closeToTray === 'boolean'
        ? record.closeToTray
        : DEFAULT_DESKTOP_SETTINGS.closeToTray,
    startMinimized:
      typeof record.startMinimized === 'boolean'
        ? record.startMinimized
        : DEFAULT_DESKTOP_SETTINGS.startMinimized,
  };
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktopClient()) {
    throw new Error('Desktop-Einstellungen sind nur in der Desktop-App verfügbar.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

export async function getDesktopSettings(): Promise<DesktopSettings> {
  return normalizeDesktopSettings(await invokeCommand<unknown>('get_desktop_settings'));
}

export async function saveDesktopSettings(settings: DesktopSettings): Promise<DesktopSettings> {
  return normalizeDesktopSettings(
    await invokeCommand<unknown>('set_desktop_settings', { settings }),
  );
}

export interface DesktopCapabilities {
  /** Registry-Autostart ist nur unter Windows verfügbar. */
  autostart: boolean;
}

export function normalizeDesktopCapabilities(value: unknown): DesktopCapabilities {
  const record =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  return { autostart: record.autostart === true };
}

export async function getDesktopCapabilities(): Promise<DesktopCapabilities> {
  return normalizeDesktopCapabilities(await invokeCommand<unknown>('get_desktop_capabilities'));
}

export async function getClientAutostart(): Promise<boolean> {
  return Boolean(await invokeCommand<unknown>('get_client_autostart'));
}

export async function setClientAutostart(enabled: boolean): Promise<boolean> {
  return Boolean(await invokeCommand<unknown>('set_client_autostart', { enabled }));
}
