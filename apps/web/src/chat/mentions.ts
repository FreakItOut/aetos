import type { ChatMessageView } from './messageModel';

export interface MentionMember {
  userId: string;
  handle: string;
  displayName: string;
}

const WORD_CHAR = /[\p{L}\p{N}_@]/u;

function isBoundary(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return true;
  return !WORD_CHAR.test(text[index] ?? '');
}

/** Alle Kandidaten (`@handle`, `@displayName`) eines Mitglieds. */
export function mentionTokens(member: MentionMember): string[] {
  const tokens = [`@${member.handle}`.toLowerCase()];
  if (member.displayName.trim() !== '') tokens.push(`@${member.displayName}`.toLowerCase());
  return tokens;
}

function containsToken(text: string, token: string): boolean {
  const haystack = text.toLowerCase();
  let from = 0;
  while (from <= haystack.length) {
    const index = haystack.indexOf(token, from);
    if (index === -1) return false;
    if (isBoundary(text, index - 1) && isBoundary(text, index + token.length)) return true;
    from = index + 1;
  }
  return false;
}

/** Erwähnt der Text eines der Mitglieder? Liefert userIds. */
export function findMentionedUserIds(
  text: string,
  members: readonly MentionMember[],
): string[] {
  if (text === '') return [];
  return members
    .filter((member) => mentionTokens(member).some((token) => containsToken(text, token)))
    .map((member) => member.userId);
}

function messageText(message: Pick<ChatMessageView, 'body' | 'caption'>): string {
  return [message.body ?? '', message.caption ?? ''].filter((part) => part !== '').join('\n');
}

export function messageMentionsUser(
  message: Pick<ChatMessageView, 'body' | 'caption' | 'senderUserId' | 'deleted'>,
  members: readonly MentionMember[],
  userId: string,
): boolean {
  if (message.deleted === true) return false;
  if (message.senderUserId === userId) return false;
  return findMentionedUserIds(messageText(message), members).includes(userId);
}

/** Anzahl ungelesener Nachrichten mit Erwähnung (seq > lastReadSeq). */
export function countUnreadMentions(
  messages: readonly ChatMessageView[],
  members: readonly MentionMember[],
  userId: string | null,
  lastReadSeq: number,
): number {
  if (userId === null) return 0;
  return messages.filter(
    (message) =>
      message.seq > lastReadSeq && messageMentionsUser(message, members, userId),
  ).length;
}

export function mentionSeqNumbers(
  messages: readonly ChatMessageView[],
  members: readonly MentionMember[],
  userId: string | null,
): number[] {
  if (userId === null) return [];
  return messages
    .filter((message) => messageMentionsUser(message, members, userId))
    .map((message) => message.seq);
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
}

function transformText(
  node: MdNode,
  tokens: readonly string[],
): MdNode[] | null {
  const value = node.value ?? '';
  if (value === '') return null;
  let bestIndex = -1;
  let bestToken = '';
  const lower = value.toLowerCase();
  for (const token of tokens) {
    let from = 0;
    while (from <= lower.length) {
      const index = lower.indexOf(token, from);
      if (index === -1) break;
      if (isBoundary(value, index - 1) && isBoundary(value, index + token.length)) {
        if (bestIndex === -1 || index < bestIndex) {
          bestIndex = index;
          bestToken = value.slice(index, index + token.length);
        }
        break;
      }
      from = index + 1;
    }
  }
  if (bestIndex === -1) return null;

  const before = value.slice(0, bestIndex);
  const after = value.slice(bestIndex + bestToken.length);
  const result: MdNode[] = [];
  if (before !== '') result.push({ type: 'text', value: before });
  result.push({
    type: 'link',
    url: `mention:${bestToken.slice(1)}`,
    children: [{ type: 'text', value: bestToken }],
  });
  const rest = transformText({ type: 'text', value: after }, tokens);
  if (rest !== null) result.push(...rest);
  return result;
}

function walk(node: MdNode, tokens: readonly string[]): void {
  if (node.children === undefined) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === 'text') {
      const replaced = transformText(child, tokens);
      if (replaced === null) {
        next.push(child);
      } else {
        next.push(...replaced);
      }
      continue;
    }
    if (child.type !== 'code' && child.type !== 'inlineCode' && child.type !== 'link') {
      walk(child, tokens);
    }
    next.push(child);
  }
  node.children = next;
}

/**
 * remark-Plugin: markiert @handle/@displayName als `mention:`-Links. Die
 * Markdown-Komponente rendert sie als <mark>, ohne HTML-Raw zu erlauben.
 */
export function remarkMentions(names: readonly string[]): () => (tree: MdNode) => void {
  const tokens = [...new Set(names.map((name) => name.toLowerCase()))].filter(
    (token) => token.length > 1,
  );
  return () => (tree: MdNode): void => {
    if (tokens.length > 0) walk(tree, tokens);
  };
}
