import type { ChatMessage, MessageKind } from '@nexus/protocol';
import type { DecryptedEvent, FileReference, OutgoingPayload } from '@nexus/sdk';

/**
 * Anzeige-Modell einer Chat-Nachricht. Optimistische eigene Nachrichten
 * (`local: true`, `seq: Number.MAX_SAFE_INTEGER`, `id: local:<clientId>`)
 * werden ersetzt, sobald Server-Antwort oder Sync-Push mit derselben
 * `clientId` eintrifft.
 */

export type MessageDeliveryStatus = 'sending' | 'queued' | 'sent' | 'failed';

export interface ChatMessageView {
  /** Server-ID oder `local:<clientId>` für optimistische Nachrichten. */
  id: string;
  /** Server-Sequenz; `Number.MAX_SAFE_INTEGER` für noch nicht gesendete. */
  seq: number;
  clientId: string | null;
  senderUserId: string;
  senderDeviceId: string;
  kind: MessageKind;
  createdAt: string;
  editedAt: string | null;
  // text
  body?: string | undefined;
  replyToMessageId?: string | null | undefined;
  // file
  attachments?: FileReference[] | undefined;
  caption?: string | null | undefined;
  // reaction (kind === 'reaction'; nicht als eigene Nachricht angezeigt)
  reactionTargetId?: string | undefined;
  reactionEmoji?: string | undefined;
  reactionAction?: 'add' | 'remove' | undefined;
  // lokal
  status?: MessageDeliveryStatus | undefined;
  sendError?: string | undefined;
  local?: boolean | undefined;
  deleted?: boolean | undefined;
  undecryptable?: { reason: string } | undefined;
}

export const LOCAL_SEQ = Number.MAX_SAFE_INTEGER;
export const REACTION_EMOJIS = ['👍', '❤️', '😂', '🎉'] as const;

export interface ReactionSummary {
  emoji: string;
  count: number;
  mine: boolean;
  users: string[];
}

// ── Vergleich & Sortierung ─────────────────────────────────────────────────

function seqKey(message: ChatMessageView): number {
  return message.local === true ? LOCAL_SEQ : message.seq;
}

export function compareMessages(a: ChatMessageView, b: ChatMessageView): number {
  const seqDiff = seqKey(a) - seqKey(b);
  if (seqDiff !== 0) return seqDiff;
  const timeDiff = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (timeDiff !== 0) return timeDiff;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function sortMessages(list: ChatMessageView[]): ChatMessageView[] {
  return [...list].sort(compareMessages);
}

// ── Einfügen & Dedupe ──────────────────────────────────────────────────────

/**
 * Nachricht einfügen, sortiert nach `seq`. Dedupe:
 *  - gleiche Server-`id` wird ersetzt,
 *  - gleiche nicht-leere `clientId` wird ersetzt (optimistisch → Server,
 *    Server-Antwort → Sync-Push; keine Duplikate).
 */
export function insertMessageSorted(list: ChatMessageView[], message: ChatMessageView): ChatMessageView[] {
  // Undecryptable-Karte darf eine bereits entschlüsselte Nachricht NICHT
  // überschreiben (Doppelzustellung Initial-Load + Sync-Push).
  const existingWithId = list.find((existing) => existing.id === message.id);
  if (
    existingWithId !== undefined &&
    existingWithId.undecryptable === undefined &&
    message.undecryptable !== undefined
  ) {
    return list;
  }
  const filtered = list.filter((existing) => {
    if (existing.id === message.id) return false;
    if (message.clientId !== null && existing.clientId === message.clientId && existing.id !== message.id) {
      return false;
    }
    return true;
  });
  filtered.push(message);
  filtered.sort(compareMessages);
  return filtered;
}

/** Ältere Seiten (`before=…`) mit vorhandenen Nachrichten zusammenführen. */
export function mergeOlderMessages(existing: ChatMessageView[], older: ChatMessageView[]): ChatMessageView[] {
  let merged = [...existing];
  for (const message of older) {
    merged = insertMessageSorted(merged, message);
  }
  return merged;
}

/**
 * Nur Content-Nachrichten dürfen für eine Vorschau entschlüsselt werden —
 * `control` (z. B. `call_key`/Key-Distribution) und `reaction` niemals, sonst
 * können Control-Nachrichten vor ihrer Sender-Key-Distribution scheitern.
 */
export function isPreviewDecryptable(kind: MessageKind): boolean {
  return kind === 'text' || kind === 'file';
}

/** Ist die Server-`id` bereits in der Liste? (Dedupe vor `decryptMessage`.) */
export function isKnownMessage(list: ChatMessageView[], id: string): boolean {
  return list.some((message) => message.id === id);
}

/** Eigene optimistische Nachricht durch Server-Stand ersetzen. */
export function replaceOwnMessage(
  list: ChatMessageView[],
  clientId: string,
  server: ChatMessageView,
): ChatMessageView[] {
  const filtered = list.filter(
    (existing) => !(existing.local === true && existing.clientId === clientId) && existing.id !== server.id,
  );
  filtered.push(server);
  filtered.sort(compareMessages);
  return filtered;
}

// ── Seq-Grenzen ────────────────────────────────────────────────────────────

/** Höchste Server-Sequenz (ohne lokale). null, wenn keine Server-Nachricht. */
export function highestSeq(list: ChatMessageView[]): number | null {
  let max: number | null = null;
  for (const message of list) {
    if (message.local === true) continue;
    if (max === null || message.seq > max) max = message.seq;
  }
  return max;
}

/** Niedrigste Server-Sequenz (Cursor für „Älter laden"). null, wenn leer. */
export function oldestSeq(list: ChatMessageView[]): number | null {
  let min: number | null = null;
  for (const message of list) {
    if (message.local === true) continue;
    if (min === null || message.seq < min) min = message.seq;
  }
  return min;
}

// ── Event-Anwendung ────────────────────────────────────────────────────────

/** Anzeigbare Nachricht? (Reaktionen/Control/Key-Distribution nicht) */
export function isDisplayable(message: ChatMessageView): boolean {
  if (message.undecryptable !== undefined) return true; // undecryptable-Karte immer zeigen
  if (message.kind === 'reaction') return false;
  if (message.kind === 'control') return false;
  return true;
}

export function displayableMessages(list: ChatMessageView[]): ChatMessageView[] {
  return list.filter(isDisplayable);
}

function baseFromServer(message: ChatMessage): ChatMessageView {
  return {
    id: message.id,
    seq: message.seq,
    clientId: null,
    senderUserId: message.senderUserId,
    senderDeviceId: message.senderDeviceId,
    kind: message.kind,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
  };
}

export function viewFromTextEvent(
  event: Extract<DecryptedEvent, { type: 'text' }>,
): ChatMessageView {
  return {
    ...baseFromServer(event.message),
    kind: 'text',
    body: event.body,
    replyToMessageId: event.replyToMessageId,
    clientId: event.clientId,
    status: 'sent',
  };
}

export function viewFromFileEvent(
  event: Extract<DecryptedEvent, { type: 'file' }>,
): ChatMessageView {
  return {
    ...baseFromServer(event.message),
    kind: 'file',
    attachments: event.attachments,
    caption: event.caption,
    clientId: event.clientId,
    status: 'sent',
  };
}

export function viewFromReactionEvent(
  event: Extract<DecryptedEvent, { type: 'reaction' }>,
): ChatMessageView {
  return {
    ...baseFromServer(event.message),
    kind: 'reaction',
    reactionTargetId: event.targetMessageId,
    reactionEmoji: event.emoji,
    reactionAction: event.action,
  };
}

export function undecryptableView(message: ChatMessage, reason: string): ChatMessageView {
  return { ...baseFromServer(message), undecryptable: { reason } };
}

/** Gleicher Ursprung (Nutzer + Gerät)? Schützt vor fremden Edits/Deletes. */
export function isSameOrigin(
  a: Pick<ChatMessage, 'senderUserId' | 'senderDeviceId'>,
  b: Pick<ChatMessageView, 'senderUserId' | 'senderDeviceId'>,
): boolean {
  return a.senderUserId === b.senderUserId && a.senderDeviceId === b.senderDeviceId;
}

export function applyEditEvent(list: ChatMessageView[], event: Extract<DecryptedEvent, { type: 'edit' }>): ChatMessageView[] {
  return list.map((message) => {
    if (message.id !== event.targetMessageId) return message;
    // Nur der ursprüngliche Sender (Nutzer + Gerät) darf bearbeiten.
    if (!isSameOrigin(event.message, message)) return message;
    return { ...message, body: event.body, editedAt: event.message.createdAt };
  });
}

export function applyDeleteEvent(list: ChatMessageView[], event: Extract<DecryptedEvent, { type: 'delete' }>): ChatMessageView[] {
  return list.map((message) => {
    if (message.id !== event.targetMessageId) return message;
    // Nur der ursprüngliche Sender (Nutzer + Gerät) darf löschen.
    if (!isSameOrigin(event.message, message)) return message;
    const next: ChatMessageView = { ...message, deleted: true };
    delete next.body;
    delete next.attachments;
    return next;
  });
}

/** Entschlüsseltes Event anwenden. Reaktionen/Control werden gespeichert, nicht angezeigt. */
export function applyDecryptedEvent(list: ChatMessageView[], event: DecryptedEvent): ChatMessageView[] {
  switch (event.type) {
    case 'text':
      return insertMessageSorted(list, viewFromTextEvent(event));
    case 'file':
      return insertMessageSorted(list, viewFromFileEvent(event));
    case 'reaction':
      return insertMessageSorted(list, viewFromReactionEvent(event));
    case 'edit':
      return applyEditEvent(list, event);
    case 'delete':
      return applyDeleteEvent(list, event);
    case 'key_distribution':
    case 'call_key':
      // Control-Metadaten (Key-Verteilung) sind keine Chat-Nachrichten.
      return list;
    case 'undecryptable':
      // Eine bereits entschlüsselte Nachricht (gleiche id) NICHT überschreiben
      // (Doppelzustellung: Initial-Load + Sync-Push).
      if (isKnownMessage(list, event.message.id)) return list;
      return insertMessageSorted(list, undecryptableView(event.message, event.reason));
  }
}

// ── Reaktions-Aggregation ──────────────────────────────────────────────────

/**
 * Reaktionen auf eine Ziel-Nachricht aggregieren. Pro Nutzer + Emoji zählt
 * der letzte (nach `seq`) add/remove. Bekannte Emojis (👍 ❤️ 😂 🎉) zuerst.
 */
export function aggregateReactions(
  list: ChatMessageView[],
  targetMessageId: string,
  myUserId: string | null,
): ReactionSummary[] {
  const reactions = list
    .filter(
      (message) =>
        message.kind === 'reaction' && message.reactionTargetId === targetMessageId && message.reactionEmoji !== undefined,
    )
    .sort(compareMessages);

  // key: `${senderUserId}|${emoji}` → action (letzter gewinnt)
  const lastAction = new Map<string, { emoji: string; user: string; action: 'add' | 'remove' }>();
  for (const reaction of reactions) {
    const emoji = reaction.reactionEmoji;
    if (emoji === undefined) continue;
    const key = `${reaction.senderUserId}|${emoji}`;
    lastAction.set(key, { emoji, user: reaction.senderUserId, action: reaction.reactionAction ?? 'add' });
  }

  const byEmoji = new Map<string, { users: string[]; mine: boolean }>();
  for (const { emoji, user, action } of lastAction.values()) {
    if (action !== 'add') continue;
    const bucket = byEmoji.get(emoji) ?? { users: [], mine: false };
    bucket.users.push(user);
    if (myUserId !== null && user === myUserId) bucket.mine = true;
    byEmoji.set(emoji, bucket);
  }

  const knownOrder = (emoji: string): number => {
    const index = (REACTION_EMOJIS as readonly string[]).indexOf(emoji);
    return index === -1 ? REACTION_EMOJIS.length : index;
  };

  return [...byEmoji.entries()]
    .map(([emoji, bucket]) => ({ emoji, count: bucket.users.length, mine: bucket.mine, users: bucket.users }))
    .sort((a, b) => knownOrder(a.emoji) - knownOrder(b.emoji) || a.emoji.localeCompare(b.emoji));
}

/** Hat der Nutzer mit `emoji` auf `targetMessageId` reagiert? */
export function hasOwnReaction(list: ChatMessageView[], targetMessageId: string, emoji: string, myUserId: string | null): boolean {
  if (myUserId === null) return false;
  return aggregateReactions(list, targetMessageId, myUserId).some(
    (reaction) => reaction.emoji === emoji && reaction.mine,
  );
}

// ── Optimistische Nachricht ────────────────────────────────────────────────

export function makeOptimisticText(params: {
  clientId: string;
  senderUserId: string;
  senderDeviceId: string;
  body: string;
  replyToMessageId?: string | null | undefined;
  createdAt: string;
}): ChatMessageView {
  return {
    id: `local:${params.clientId}`,
    seq: LOCAL_SEQ,
    clientId: params.clientId,
    senderUserId: params.senderUserId,
    senderDeviceId: params.senderDeviceId,
    kind: 'text',
    createdAt: params.createdAt,
    editedAt: null,
    body: params.body,
    replyToMessageId: params.replyToMessageId ?? null,
    status: 'sending',
    local: true,
  };
}

export function makeOptimisticFile(params: {
  clientId: string;
  senderUserId: string;
  senderDeviceId: string;
  attachments: FileReference[];
  caption?: string | null | undefined;
  createdAt: string;
}): ChatMessageView {
  return {
    id: `local:${params.clientId}`,
    seq: LOCAL_SEQ,
    clientId: params.clientId,
    senderUserId: params.senderUserId,
    senderDeviceId: params.senderDeviceId,
    kind: 'file',
    createdAt: params.createdAt,
    editedAt: null,
    attachments: params.attachments,
    caption: params.caption ?? null,
    status: 'sending',
    local: true,
  };
}

export function setMessageStatus(list: ChatMessageView[], clientId: string, status: MessageDeliveryStatus, sendError?: string): ChatMessageView[] {
  return list.map((message) => {
    if (message.clientId !== clientId || message.local !== true) return message;
    const next: ChatMessageView = { ...message, status };
    if (sendError !== undefined) next.sendError = sendError;
    else delete next.sendError;
    return next;
  });
}

// ── Synthetisches Event aus Server + bekanntem Payload (eigene Sends) ──────

/**
 * Eigene gesendete Nachricht: Server-Stand + bekannter Klartext-Payload
 * (+ clientId aus `encryptForConversation.local`) als `DecryptedEvent`.
 * Own-Sync-Push und Server-Antwort werden per Dedupe zusammengeführt.
 */
export function syntheticEventFromPayload(
  server: ChatMessage,
  payload: OutgoingPayload,
  clientId: string,
): DecryptedEvent | null {
  switch (payload.type) {
    case 'text':
      return {
        type: 'text',
        message: server,
        body: payload.body,
        replyToMessageId: payload.replyToMessageId ?? null,
        clientId,
      };
    case 'file':
      return {
        type: 'file',
        message: server,
        caption: payload.caption ?? null,
        attachments: payload.attachments,
        clientId,
      };
    case 'reaction':
      return {
        type: 'reaction',
        message: server,
        targetMessageId: payload.targetMessageId,
        emoji: payload.emoji,
        action: payload.action,
      };
    case 'edit':
      return { type: 'edit', message: server, targetMessageId: payload.targetMessageId, body: payload.body };
    case 'delete':
      return { type: 'delete', message: server, targetMessageId: payload.targetMessageId };
    case 'call_key':
      // Call-Keys werden nicht über den optimistischen Chat-Pfad gesendet.
      return null;
  }
}
