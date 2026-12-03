import type { ConversationSummary } from '@nexus/protocol';
import { conversationTitle } from './conversationSort';

/** Vorschau der letzten Nachricht (ohne Entschlüsselung — nur Metadaten). */
export function conversationPreview(conversation: ConversationSummary): string {
  const last = conversation.lastMessage;
  if (last !== null) {
    if (last.kind === 'file') return '📎 Anhang';
    if (last.kind === 'reaction') return 'Reaktion';
    if (last.kind === 'control') return 'Systemnachricht';
    return 'Nachricht';
  }
  return conversation.kind === 'group'
    ? `${conversation.members.length} Mitglieder`
    : 'Noch keine Nachrichten';
}

/** Suchtext einer Konversation: Titel + Vorschau der letzten Nachricht. */
export function conversationSearchText(
  conversation: ConversationSummary,
  myUserId: string | null,
): string {
  return `${conversationTitle(conversation, myUserId)}\n${conversationPreview(conversation)}`.toLowerCase();
}

/** Clientseitiger Filter (Titel + letzte Nachricht), case-insensitiv. */
export function filterConversations(
  conversations: readonly ConversationSummary[],
  myUserId: string | null,
  query: string,
): ConversationSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...conversations];
  return conversations.filter((conversation) =>
    conversationSearchText(conversation, myUserId).includes(needle),
  );
}
