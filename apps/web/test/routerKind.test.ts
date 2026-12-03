import { describe, expect, it } from 'vitest';
import { resolveRouterKind } from '../src/lib/router';

describe('Router-Wahl', () => {
  it('Web → BrowserRouter', () => {
    expect(resolveRouterKind(false)).toBe('browser');
  });

  it('Tauri-Release → HashRouter (Reload auf Unterseite bleibt gültig)', () => {
    expect(resolveRouterKind(true)).toBe('hash');
  });
});
