import type { ConversationSummary } from '@nexus/protocol';
import { messagesFor, type Language } from '../i18n/I18nProvider';
import { displayNameFor, type Contact } from '../lib/contacts';

/** Zeitpunkt der letzten Aktivität (letzte Nachricht, sonst Erstellung). */
export function conversationLastActivity(conversation: ConversationSummary): number {
  const lastMessageAt = conversation.lastMessage ? Date.parse(conversation.lastMessage.createdAt) : NaN;
  if (!Number.isNaN(lastMessageAt)) return lastMessageAt;
  return Date.parse(conversation.createdAt);
}

/** Konversationen absteigend nach letzter Aktivität; stabil per ID. */
export function sortConversations(list: ConversationSummary[]): ConversationSummary[] {
  return [...list].sort((a, b) => {
    const diff = conversationLastActivity(b) - conversationLastActivity(a);
    if (diff !== 0) return diff;
    if (a.id === b.id) return 0;
    return a.id < b.id ? -1 : 1;
  });
}

/**
 * Anzeigename: Titel, sonst andere Mitglieder, sonst „Konversation".
 *
 * Lokale Kontakt-Spitznamen haben Vorrang vor dem Server-Anzeigenamen
 * (`contacts`). Ohne Kontakte bleibt das Verhalten exakt wie vorher.
 */
export function conversationTitle(
  conversation: ConversationSummary,
  myUserId: string | null,
  language: Language = 'de',
  contacts: readonly Contact[] = [],
): string {
  const title = conversation.title?.trim();
  if (title) return title;
  const others = conversation.members.filter((member) => member.userId !== myUserId);
  if (others.length > 0) {
    return others
      .map((member) => displayNameFor(member.handle, member.displayName, contacts))
      .join(', ');
  }
  const messages = messagesFor(language);
  return conversation.kind === 'group' ? messages['chat.group'] : messages['chat.conversation'];
}

/** Mitgliederzahl-Text. */
export function conversationMemberCount(conversation: ConversationSummary): number {
  return conversation.members.length;
}
