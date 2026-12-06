/**
 * Lokaler Chat-Export (Markdown/TXT).
 *
 * Grundprinzipien:
 *  - Exportiert wird **lokal entschlüsselter Klartext** (die aufrufende UI
 *    übergibt bereits entschlüsselte Nachrichten). Es gibt keinen
 *    Server-Upload und keinen API-Aufruf.
 *  - Der Export ist **unverschlüsselt** — die UI muss das vor dem Download
 *    deutlich anzeigen; `unencryptedWarning` liefert den Text dafür.
 *  - Zeitraum ist wählbar (`from`/`to` inklusiv, auf Nachrichten-Zeitstempel).
 *  - Anhänge erscheinen als Platzhalter (der Blob selbst wird nicht exportiert).
 *
 * Die Kernfunktionen sind rein (keine React-/DOM-Abhängigkeit), damit der
 * Export-Inhalt direkt getestet werden kann; nur `downloadFile` fasst DOM an.
 */
import type { ChatMessageView } from '../chat/messageModel';
import type { Language } from '../i18n/I18nProvider';
import { translate } from '../i18n/I18nProvider';
import { formatMessageTime, dayKey } from '../chat/timeFormat';

export type ExportFormat = 'markdown' | 'txt';

export interface ExportRange {
  /** Inklusiv; `null` = offen. */
  from: Date | null;
  /** Inklusiv (ganzer Tag); `null` = offen. */
  to: Date | null;
}

export interface ExportMember {
  userId: string;
  displayName: string;
}

export interface ExportInput {
  format: ExportFormat;
  title: string;
  conversationId: string;
  language: Language;
  messages: readonly ChatMessageView[];
  members: readonly ExportMember[];
  range?: ExportRange | undefined;
  /** RFC-4180-artiges CSV nur für Tests? Nein — bewusst nur MD/TXT. */
  exportedAt?: Date | undefined;
}

export interface ExportResult {
  filename: string;
  mimeType: string;
  content: string;
  messageCount: number;
}

/** Dateiname: `chat-<slug>-YYYYMMDD-HHmm.<ext>` (ohne Sonderzeichen). */
export function exportFilename(input: {
  title: string;
  format: ExportFormat;
  at?: Date | undefined;
}): string {
  const at = input.at ?? new Date();
  const slug =
    input.title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'chat';
  const pad = (value: number): string => String(value).padStart(2, '0');
  const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}`;
  return `chat-${slug}-${stamp}.${input.format === 'markdown' ? 'md' : 'txt'}`;
}

/** Ist eine Nachricht im gewählten Zeitraum? (lokal, inklusive Grenzen) */
export function isWithinRange(createdAt: string, range: ExportRange): boolean {
  const time = Date.parse(createdAt);
  if (!Number.isFinite(time)) return false;
  if (range.from !== null && time < range.from.getTime()) return false;
  if (range.to !== null) {
    // Ganzen Endtag einschließen: bis 23:59:59.999 des `to`-Kalendertages.
    const end = new Date(
      range.to.getFullYear(),
      range.to.getMonth(),
      range.to.getDate(),
      23,
      59,
      59,
      999,
    );
    if (time > end.getTime()) return false;
  }
  return true;
}

/** Anzeigbare, nicht gelöschte Nachrichten im Zeitraum, chronologisch. */
export function exportableMessages(
  messages: readonly ChatMessageView[],
  range?: ExportRange | undefined,
): ChatMessageView[] {
  return messages
    .filter((message) => message.deleted !== true)
    .filter((message) => message.undecryptable === undefined)
    .filter((message) => !message.local || message.body !== undefined)
    .filter((message) => (range === undefined ? true : isWithinRange(message.createdAt, range)))
    .sort((a, b) => {
      const time = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      if (time !== 0) return time;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** Zeileninhalt einer Nachricht: Text, Bildunterschrift, Anhangs-Hinweis. */
function bodyLines(message: ChatMessageView, language: Language): string[] {
  const lines: string[] = [];
  if (typeof message.body === 'string' && message.body !== '') lines.push(message.body);
  if (typeof message.caption === 'string' && message.caption !== '') lines.push(message.caption);
  if (message.kind === 'file' && (message.attachments?.length ?? 0) > 0) {
    lines.push(
      translate(language, 'export.attachment', { count: message.attachments?.length ?? 0 }),
    );
  }
  if (message.editedAt !== null) lines.push(translate(language, 'export.edited'));
  return lines;
}

function senderName(message: ChatMessageView, members: readonly ExportMember[], language: Language): string {
  return (
    members.find((member) => member.userId === message.senderUserId)?.displayName ??
    translate(language, 'common.unknown')
  );
}

/**
 * Erzeugt den Exportinhalt. `messages` **müssen bereits entschlüsselt** sein;
 * undecryptable Karten werden bewusst ausgelassen und im Kopf erwähnt.
 */
export function buildExport(input: ExportInput): ExportResult {
  const exportedAt = input.exportedAt ?? new Date();
  const selected = exportableMessages(input.messages, input.range);
  const undecryptableCount = input.messages.filter(
    (message) => message.undecryptable !== undefined,
  ).length;

  const header: string[] = [];
  if (input.format === 'markdown') {
    header.push(`# ${input.title}`);
    header.push('');
    header.push(`- ${translate(input.language, 'export.exportedAt', { when: exportedAt.toISOString() })}`);
    header.push(`- ${translate(input.language, 'export.messageCount', { count: selected.length })}`);
    header.push(`- ${translate(input.language, 'export.unencrypted')}`);
    if (undecryptableCount > 0) {
      header.push(`- ${translate(input.language, 'export.skipped', { count: undecryptableCount })}`);
    }
    header.push('');
    header.push('---');
    header.push('');
  } else {
    header.push(`${input.title}`);
    header.push(`${translate(input.language, 'export.exportedAt', { when: exportedAt.toISOString() })}`);
    header.push(translate(input.language, 'export.messageCount', { count: selected.length }));
    header.push(translate(input.language, 'export.unencrypted'));
    if (undecryptableCount > 0) {
      header.push(translate(input.language, 'export.skipped', { count: undecryptableCount }));
    }
    header.push('');
    header.push('='.repeat(40));
    header.push('');
  }

  const body: string[] = [];
  let lastDay: string | null = null;
  for (const message of selected) {
    const day = dayKey(message.createdAt);
    if (day !== lastDay) {
      body.push(input.format === 'markdown' ? `## ${day}` : `--- ${day} ---`);
      lastDay = day;
    }
    const time = formatMessageTime(message.createdAt, input.language);
    const sender = senderName(message, input.members, input.language);
    const lines = bodyLines(message, input.language);
    if (input.format === 'markdown') {
      body.push(`**${time} · ${sender}**`);
      for (const line of lines) body.push('', line);
      body.push('');
    } else {
      body.push(`[${time}] ${sender}:`);
      for (const line of lines) body.push(`  ${line}`);
      body.push('');
    }
  }

  if (selected.length === 0) {
    body.push(translate(input.language, 'export.empty'));
  }

  return {
    filename: exportFilename({ title: input.title, format: input.format, at: exportedAt }),
    mimeType: input.format === 'markdown' ? 'text/markdown' : 'text/plain',
    content: [...header, ...body].join('\n'),
    messageCount: selected.length,
  };
}

/**
 * Startet einen **lokalen** Download über einen Blob. Kein Netzwerk.
 * Liefert `false`, wenn keine DOM-Umgebung verfügbar ist (SSR/Tests).
 */
export function downloadFile(result: ExportResult): boolean {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
  const blob = new Blob([result.content], { type: `${result.mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = result.filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke verzögert, damit der Download im Browser sicher startet.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return true;
}
