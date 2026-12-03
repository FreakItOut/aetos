/**
 * Router-Wahl: Im Tauri-Bundle (`tauri://localhost`, statische Assets ohne
 * SPA-Fallback) würde ein Reload auf einer Unterseite wie `/settings` 404/leer
 * landen → `HashRouter`. Im normalen Web bleibt `BrowserRouter` (saubere URLs).
 */
export type RouterKind = 'browser' | 'hash';

export function resolveRouterKind(isTauri: boolean): RouterKind {
  return isTauri ? 'hash' : 'browser';
}
