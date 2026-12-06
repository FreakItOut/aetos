import type { ConversationSummary } from '@nexus/protocol';
import { messagesFor, translate, type Language } from '../i18n/I18nProvider';
import type { Contact } from '../lib/contacts';
import { conversationTitle } from './conversationSort';

/** Vorschau der letzten Nachricht (ohne Entschlüsselung — nur Metadaten). */
export function conversationPreview(
  conversation: ConversationSummary,
  language: Language = 'de',
): string {
  const last = conversation.lastMessage;
  if (last !== null) {
    if (last.kind === 'file') return messagesFor(language)['chat.attachment'];
    if (last.kind === 'reaction') return messagesFor(language)['chat.reaction'];
    if (last.kind === 'control') return messagesFor(language)['chat.systemMessage'];
    return messagesFor(language)['chat.message'];
  }
  return conversation.kind === 'group'
    ? translate(language, 'chat.members', { count: conversation.members.length })
    : messagesFor(language)['chat.noMessages'];
}

/** Suchtext einer Konversation: Titel + Vorschau der letzten Nachricht. */
export function conversationSearchText(
  conversation: ConversationSummary,
  myUserId: string | null,
  language: Language = 'de',
  contacts: readonly Contact[] = [],
): string {
  return `${conversationTitle(conversation, myUserId, language, contacts)}\n${conversationPreview(conversation, language)}`.toLowerCase();
}

/** Clientseitiger Filter (Titel + letzte Nachricht), case-insensitiv. */
export function filterConversations(
  conversations: readonly ConversationSummary[],
  myUserId: string | null,
  query: string,
  language: Language = 'de',
  contacts: readonly Contact[] = [],
): ConversationSummary[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...conversations];
  return conversations.filter((conversation) =>
    conversationSearchText(conversation, myUserId, language, contacts).includes(needle),
  );
}
