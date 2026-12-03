// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type * as ServerUrlModule from '../src/lib/server-url';

const serverUrlMocks = vi.hoisted(() => ({
  setServerUrl: vi.fn(),
  getServerUrl: vi.fn(() => 'https://current.example.com/api/v1'),
}));

vi.mock('../src/lib/server-url', async (importOriginal) => {
  const actual = await importOriginal<typeof ServerUrlModule>();
  return {
    ...actual,
    setServerUrl: serverUrlMocks.setServerUrl,
    getServerUrl: serverUrlMocks.getServerUrl,
  };
});

import { ServerLinkDialog } from '../src/components/ServerLinkDialog';
import {
  applyServerDeepLink,
  cancelPendingServerLink,
  getPendingServerLink,
} from '../src/lib/deep-link';

beforeEach(() => {
  cancelPendingServerLink();
  serverUrlMocks.setServerUrl.mockReset();
  serverUrlMocks.getServerUrl.mockReturnValue('https://current.example.com/api/v1');
});

afterEach(() => {
  cleanup();
  cancelPendingServerLink();
});

describe('ServerLinkDialog', () => {
  it('zeigt den Vorschlag mit aktuellem Server, neuem Server und Host', () => {
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fnext.example.com');

    render(<ServerLinkDialog reload={vi.fn()} />);

    const dialog = screen.getByTestId('server-link-dialog');
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.textContent).toContain('Server wechseln?');
    expect(dialog.textContent).toContain('next.example.com');
    expect(screen.getByTestId('server-link-current').textContent).toBe(
      'https://current.example.com/api/v1',
    );
    expect(screen.getByTestId('server-link-next').textContent).toBe(
      'https://next.example.com/api/v1',
    );
    // Kein automatisches Speichern und keine Vorauswahl auf „Wechseln".
    expect(serverUrlMocks.setServerUrl).not.toHaveBeenCalled();
    expect(screen.getByTestId('server-link-confirm')).not.toBe(document.activeElement);
  });

  it('erscheint für ein Event, das nach dem Mount eintrifft', () => {
    render(<ServerLinkDialog reload={vi.fn()} />);
    expect(screen.queryByTestId('server-link-dialog')).toBeNull();

    act(() => {
      applyServerDeepLink('nexus://server?url=https%3A%2F%2Flate.example.com');
    });

    expect(screen.getByTestId('server-link-dialog')).toBeTruthy();
    expect(screen.getByTestId('server-link-next').textContent).toBe(
      'https://late.example.com/api/v1',
    );
  });

  it('zeigt den Dialog für eine Pending-URL beim Kaltstart (vor dem Mount)', () => {
    applyServerDeepLink('https://startup.example.com/api/v1');

    render(<ServerLinkDialog reload={vi.fn()} />);

    expect(screen.getByTestId('server-link-dialog')).toBeTruthy();
    expect(screen.getByTestId('server-link-next').textContent).toBe(
      'https://startup.example.com/api/v1',
    );
  });

  it('„Wechseln" speichert die URL und lädt neu', () => {
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fnext.example.com');
    const reload = vi.fn();
    render(<ServerLinkDialog reload={reload} />);

    fireEvent.click(screen.getByTestId('server-link-confirm'));

    expect(serverUrlMocks.setServerUrl).toHaveBeenCalledWith('https://next.example.com/api/v1');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('server-link-dialog')).toBeNull();
    expect(getPendingServerLink()).toBeNull();
  });

  it('„Abbrechen" verwirft den Vorschlag ohne Änderung', () => {
    applyServerDeepLink('nexus://server?url=https%3A%2F%2Fnext.example.com');
    const reload = vi.fn();
    render(<ServerLinkDialog reload={reload} />);

    fireEvent.click(screen.getByTestId('server-link-cancel'));

    expect(serverUrlMocks.setServerUrl).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(getPendingServerLink()).toBeNull();
    expect(screen.queryByTestId('server-link-dialog')).toBeNull();
  });

  it('zeigt für eine ungültige URL keinen Dialog', () => {
    expect(applyServerDeepLink('ftp://nope')).toBe(false);

    render(<ServerLinkDialog reload={vi.fn()} />);

    expect(screen.queryByTestId('server-link-dialog')).toBeNull();
    expect(serverUrlMocks.setServerUrl).not.toHaveBeenCalled();
  });
});
