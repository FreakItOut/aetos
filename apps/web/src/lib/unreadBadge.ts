/**
 * Ungelesen-Badge im Fenster (Browser + Tauri) — reine Helfer plus ein kleiner
 * React-Hook. Die Zahlen kommen ausschließlich aus bereits geladenen Daten
 * (`ConversationSummary.unreadCount`, `readState`, Mention-Index); es gibt
 * keinen zusätzlichen API-Aufruf.
 *
 * Browser: `document.title` wird zu `(3) Aetos` und das Favicon bekommt einen
 * roten Punkt mit der Zahl (Canvas, kein Asset nötig).
 * Tauri: derselbe Titel im nativen Fenster plus Taskleisten-Badge/Overlay,
 * sofern die Shell die nötigen Rechte hat (best effort, kein neues Paket).
 */

import type { ConversationSummary } from '@nexus/protocol';
import { isTauriRuntime } from './client';

/** Maximal angezeigte Zahl; größere Werte werden als `99+` dargestellt. */
export const BADGE_MAX = 99;

/** Fällt auf den Markennamen zurück, wenn kein Dokument verfügbar ist. */
const DEFAULT_BRAND_TITLE = 'Aetos';

export interface UnreadBadgeCounts {
  /** Ungelesene Nachrichten (Server-Zähler, lokal durch readState begrenzt). */
  unread: number;
  /** Ungelesene Erwähnungen aus dem lokalen Mention-Index. */
  mentions: number;
  /** Erwähnungen außerhalb des gezählten Ungelesen-Fensters (nicht doppelt). */
  extraMentions: number;
  /** Anzuzeigender Badge-Wert (`unread + extraMentions`). */
  total: number;
}

export interface ComputeUnreadBadgeInput {
  conversations: readonly ConversationSummary[];
  myUserId: string | null;
  /** conversationId → userId → höchste gelesene Sequenz. */
  readState?: Record<string, Record<string, number>> | undefined;
  /** conversationId → erwähnende Sequenzen (Mention-Index). */
  mentionSeqs?: Record<string, readonly number[]> | undefined;
}

/** Effektiv gelesene Sequenz: Server-Stand, lokal durch `readState` angehoben. */
function effectiveReadSeq(
  conversation: ConversationSummary,
  readState: Record<string, Record<string, number>> | undefined,
  myUserId: string | null,
): number {
  const local = myUserId === null ? undefined : readState?.[conversation.id]?.[myUserId];
  return Math.max(conversation.lastReadSeq, local ?? 0);
}

/**
 * Zählt ungelesene Nachrichten und Erwähnungen. Archivierte Chats zählen nicht
 * mit (sie sind bewusst aus dem Posteingang genommen). Die Server-Zahl wird
 * gegen die Sequenzdifferenz begrenzt, damit lokal gelesene Nachrichten sofort
 * verschwinden und Control-/Reaktions-Nachrichten nicht mitzählen.
 *
 * Eine Erwähnung zählt als Nachricht mit; Erwähnungen außerhalb des
 * Ungelesen-Fensters (z. B. Server-Zähler noch nicht aktualisiert) kommen als
 * `extraMentions` hinzu — so wird nie doppelt gezählt.
 */
export function computeUnreadBadge(input: ComputeUnreadBadgeInput): UnreadBadgeCounts {
  let unread = 0;
  let mentions = 0;
  let extraMentions = 0;

  for (const conversation of input.conversations) {
    if (conversation.archived) continue;
    const lastSeq = conversation.lastMessage?.seq ?? 0;
    const readSeq = effectiveReadSeq(conversation, input.readState, input.myUserId);
    const seqUnread = Math.max(0, lastSeq - readSeq);
    const conversationUnread = Math.max(0, Math.min(conversation.unreadCount, seqUnread));
    unread += conversationUnread;

    const mentionSeqs = (input.mentionSeqs?.[conversation.id] ?? []).filter((seq) => seq > readSeq);
    mentions += mentionSeqs.length;

    // Erwähnungen über das gezählte Fenster hinaus (nicht doppelt addieren).
    const countedWindowStart = Math.max(0, lastSeq - conversationUnread);
    extraMentions += mentionSeqs.filter((seq) => seq <= countedWindowStart).length;
  }

  return { unread, mentions, extraMentions, total: unread + extraMentions };
}

/** `3` → `3`, `120` → `99+`. */
export function formatBadgeCount(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '';
  const rounded = Math.floor(count);
  return rounded > BADGE_MAX ? `${BADGE_MAX}+` : String(rounded);
}

/**
 * Fenster-/Tab-Titel: `(3) Aetos` bei Zählern > 0, sonst der Originaltitel.
 * `enabled=false` liefert immer den Originaltitel.
 */
export function formatDocumentTitle(count: number, baseTitle: string, enabled = true): string {
  const label = enabled ? formatBadgeCount(count) : '';
  return label === '' ? baseTitle : `(${label}) ${baseTitle}`;
}

// ── Browser: Favicon (Canvas) ────────────────────────────────────────────────

const BRAND_BACKGROUND = '#08090c';
const BRAND_RED = '#ef1b2c';

let originalFaviconHref: string | null = null;
let originalFaviconType: string | null = null;
let faviconCaptured = false;

function faviconLink(): HTMLLinkElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

function captureFavicon(): void {
  if (faviconCaptured) return;
  const link = faviconLink();
  if (link === null) return;
  originalFaviconHref = link.getAttribute('href');
  originalFaviconType = link.getAttribute('type');
  faviconCaptured = true;
}

/** Zeichnet die Markenfläche plus roten Zähler-Punkt; `null` ohne Canvas. */
export function renderBadgeFavicon(count: number): string | null {
  if (typeof document === 'undefined') return null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
  } catch {
    return null;
  }
  const context = canvas.getContext('2d');
  if (context === null) return null;

  // Basis: dunkles, abgerundetes Quadrat mit rotem Akzentbalken.
  const radius = 14;
  context.beginPath();
  context.moveTo(radius, 0);
  context.lineTo(64 - radius, 0);
  context.quadraticCurveTo(64, 0, 64, radius);
  context.lineTo(64, 64 - radius);
  context.quadraticCurveTo(64, 64, 64 - radius, 64);
  context.lineTo(radius, 64);
  context.quadraticCurveTo(0, 64, 0, 64 - radius);
  context.lineTo(0, radius);
  context.quadraticCurveTo(0, 0, radius, 0);
  context.closePath();
  context.fillStyle = BRAND_BACKGROUND;
  context.fill();

  context.fillStyle = BRAND_RED;
  context.fillRect(12, 27, 26, 10);

  // Zähler-Punkt oben rechts.
  const label = formatBadgeCount(count);
  if (label !== '') {
    context.beginPath();
    context.arc(46, 18, 17, 0, Math.PI * 2);
    context.fillStyle = BRAND_RED;
    context.fill();
    context.lineWidth = 2;
    context.strokeStyle = BRAND_BACKGROUND;
    context.stroke();

    context.fillStyle = '#ffffff';
    context.font = `bold ${label.length > 2 ? 15 : 19}px sans-serif`;
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(label, 46, 19);
  }

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function applyFavicon(count: number): void {
  const link = faviconLink();
  if (link === null) return;
  captureFavicon();
  if (count <= 0) {
    if (originalFaviconHref !== null) link.setAttribute('href', originalFaviconHref);
    if (originalFaviconType !== null) link.setAttribute('type', originalFaviconType);
    return;
  }
  const dataUrl = renderBadgeFavicon(count);
  if (dataUrl === null) return;
  link.setAttribute('href', dataUrl);
  link.setAttribute('type', 'image/png');
}

// ── Tauri: Fenstertitel + Taskleisten-Badge ──────────────────────────────────

/** Tauri-Command (siehe `apps/desktop/src-tauri/src/lib.rs`). */
export const WINDOW_UNREAD_BADGE_COMMAND = 'set_window_unread_badge';

/**
 * Setzt Titel und Taskleisten-Badge über den eigenen Rust-Command. Kein
 * zusätzliches Tauri-Plugin/Recht nötig; Fehler (kein Tauri, kein Fenster)
 * werden still ignoriert, der Browser-Titel bleibt gültig.
 */
async function applyTauriWindowBadge(count: number, title: string): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke(WINDOW_UNREAD_BADGE_COMMAND, { count, title });
  } catch {
    // Browser/ältere Shell: der `document.title`-Pfad genügt.
  }
}

// ── Anwenden ─────────────────────────────────────────────────────────────────

export interface SyncUnreadBadgeInput {
  /** Anzuzeigender Zähler (bereits inkl. Erwähnungen). */
  count: number;
  /** Einstellung „Ungelesen-Zähler anzeigen". */
  enabled: boolean;
  /** Optionaler Originaltitel (Default: beim ersten Aufruf gemerkt). */
  baseTitle?: string | undefined;
}

export interface SyncUnreadBadgeResult {
  title: string;
  count: number;
  faviconUpdated: boolean;
}

let rememberedBaseTitle: string | null = null;

/** Nur für Tests: gemerkten Originaltitel vergessen. */
export function resetUnreadBadgeCache(): void {
  rememberedBaseTitle = null;
  faviconCaptured = false;
  originalFaviconHref = null;
  originalFaviconType = null;
}

/** Entfernt einen bereits vorhandenen `(3) `-Präfix (z. B. nach Hot-Reload). */
function stripBadgePrefix(title: string): string {
  const match = /^\(\d+\+?\)\s+/.exec(title);
  return match === null ? title : title.slice(match[0].length);
}

function baseTitleFor(input: SyncUnreadBadgeInput): string {
  if (input.baseTitle !== undefined && input.baseTitle !== '') return input.baseTitle;
  if (rememberedBaseTitle === null) {
    const current = typeof document === 'undefined' ? '' : stripBadgePrefix(document.title.trim());
    rememberedBaseTitle = current === '' ? DEFAULT_BRAND_TITLE : current;
  }
  return rememberedBaseTitle;
}

/**
 * Setzt Titel und Favicon (Browser) sowie Titel/Badge (Tauri). Bei `0` oder
 * deaktivierter Einstellung wird der Originalzustand wiederhergestellt.
 */
export function syncUnreadBadge(input: SyncUnreadBadgeInput): SyncUnreadBadgeResult {
  const baseTitle = baseTitleFor(input);
  const activeCount = input.enabled && input.count > 0 ? Math.floor(input.count) : 0;
  const title = formatDocumentTitle(activeCount, baseTitle, input.enabled);

  if (typeof document !== 'undefined' && document.title !== title) {
    document.title = title;
  }
  applyFavicon(activeCount);

  if (typeof window !== 'undefined' && isTauriRuntime()) {
    void applyTauriWindowBadge(activeCount, title);
  }

  return { title, count: activeCount, faviconUpdated: activeCount > 0 };
}
