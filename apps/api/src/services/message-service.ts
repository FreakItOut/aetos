import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { type ChatMessage, type MessageKind, type SendMessageRequest } from '@nexus/protocol';
import { base64UrlSchema } from '@nexus/protocol';
import type { Db } from '../db/client';
import {
  attachments,
  conversationMembers,
  conversations,
  devices,
  messageAttachments,
  messageEnvelopes,
  messages,
  type MessageRow,
} from '../db/schema';
import { ApiError } from '../lib/errors';
import type { AuditService } from './audit-service';
import type { ConversationService } from './conversation-service';

export interface MessageDelivery {
  deviceId: string;
  conversationId: string;
  message: ChatMessage;
}

/**
 * Nachrichten-Pipeline (E2EE).
 *
 * Der Server sieht ausschließlich Envelopes (Ciphertext + Ratchet-Header),
 * validiert die **Empfängermenge** (kein Versand an fremde Geräte-IDs) und
 * garantiert Idempotenz über `(senderDeviceId, clientId)`. Ausgeliefert wird
 * pro Empfänger-Gerät genau sein eigenes Envelope — oder der gemeinsame
 * Gruppen-Ciphertext bei Sender-Key-Nachrichten.
 */
export class MessageService {
  constructor(
    private readonly deps: {
      db: Db;
      audit: AuditService;
      conversations: ConversationService;
    },
  ) {}

  async send(input: {
    userId: string;
    deviceId: string;
    conversationId: string;
    request: SendMessageRequest;
  }): Promise<{ message: ChatMessage; deliveries: MessageDelivery[] }> {
    const membership = await this.deps.conversations.requireMembership(
      input.userId,
      input.conversationId,
    );

    // Idempotenz zuerst (vor jedem Epochen-/Envelope-Check): Ein Retry einer
    // bereits gespeicherten Nachricht liefert auch nach Mitgliederwechsel die
    // gespeicherte Nachricht statt eines 400.
    const [existing] = await this.deps.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.senderDeviceId, input.deviceId),
          eq(messages.clientId, input.request.clientId),
        ),
      )
      .limit(1);
    if (existing) {
      return {
        message: await this.#toDto(existing, input.deviceId),
        deliveries: [],
      };
    }

    // Gruppen-Epoche durchsetzen: Clients müssen nach Mitgliederwechsel neu
    // verteilen; veraltete Sender-Keys werden nicht stillschweigend akzeptiert.
    const groupEnvelope = input.request.groupEnvelope;
    if (groupEnvelope && groupEnvelope.epoch !== membership.keyEpoch) {
      throw ApiError.validation(
        'Gruppen-Epoche ist veraltet. Bitte Sender-Key für die aktuelle Epoche neu verteilen.',
      );
    }

    const targetDeviceIds = await this.deps.conversations.targetDeviceIdSet(input.conversationId);
    for (const envelope of input.request.envelopes) {
      if (!targetDeviceIds.has(envelope.recipientDeviceId)) {
        throw ApiError.validation(
          'Envelope ist für ein Gerät bestimmt, das nicht zur Konversation gehört.',
        );
      }
    }

    const attachmentIds = [...new Set(input.request.attachmentIds ?? [])];
    if (attachmentIds.length > 0) {
      const rows = await this.deps.db
        .select({ id: attachments.id, status: attachments.status })
        .from(attachments)
        .where(
          and(eq(attachments.uploaderUserId, input.userId), inArray(attachments.id, attachmentIds)),
        );
      const complete = rows.filter((row) => row.status === 'complete');
      if (complete.length !== attachmentIds.length) {
        throw ApiError.validation('Anhang fehlt oder ist noch nicht vollständig hochgeladen.');
      }
    }

    const created = await this.deps.db.transaction(async (tx) => {
      const [message] = await tx
        .insert(messages)
        .values({
          conversationId: input.conversationId,
          senderUserId: input.userId,
          senderDeviceId: input.deviceId,
          clientId: input.request.clientId,
          kind: input.request.kind,
          replyToMessageId: input.request.replyToMessageId ?? null,
          threadRootId: input.request.threadRootId ?? null,
          groupPayload: groupEnvelope ? Buffer.from(decodeBase64Url(groupEnvelope.payload)) : null,
          groupEpoch: groupEnvelope?.epoch ?? null,
        })
        .returning();
      if (!message) throw ApiError.internal('Nachricht konnte nicht gespeichert werden.');

      if (input.request.envelopes.length > 0) {
        await tx.insert(messageEnvelopes).values(
          input.request.envelopes.map((envelope) => ({
            messageId: message.id,
            recipientDeviceId: envelope.recipientDeviceId,
            ciphertext: Buffer.from(decodeBase64Url(envelope.ciphertext, 'Ciphertext')),
            header: envelope.header,
            prekeyMessage: decodePrekeyMessage(envelope.prekeyMessage),
          })),
        );
      }
      if (attachmentIds.length > 0) {
        await tx.insert(messageAttachments).values(
          attachmentIds.map((attachmentId, position) => ({
            messageId: message.id,
            attachmentId,
            position,
          })),
        );
      }
      await tx
        .update(conversations)
        .set({ lastMessageSeq: message.seq })
        .where(eq(conversations.id, input.conversationId));
      return message;
    });

    // Zustell-Payloads: je Zielgerät genau die passende Sicht.
    const deliveries: MessageDelivery[] = [];
    for (const envelope of input.request.envelopes) {
      deliveries.push({
        deviceId: envelope.recipientDeviceId,
        conversationId: input.conversationId,
        message: await this.#toDto(created, envelope.recipientDeviceId),
      });
    }
    if (groupEnvelope) {
      // Ein gemeinsamer Ciphertext für alle Zielgeräte (Sender Keys).
      const withOwnEnvelope = new Set(input.request.envelopes.map((e) => e.recipientDeviceId));
      for (const deviceId of targetDeviceIds) {
        if (withOwnEnvelope.has(deviceId)) continue;
        deliveries.push({
          deviceId,
          conversationId: input.conversationId,
          message: await this.#toDto(created, deviceId),
        });
      }
    }

    return { message: await this.#toDto(created, input.deviceId), deliveries };
  }

  async list(input: {
    userId: string;
    deviceId: string;
    conversationId: string;
    after?: number | undefined;
    before?: number | undefined;
    limit: number;
  }): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
    await this.deps.conversations.requireMembership(input.userId, input.conversationId);
    const limit = Math.min(Math.max(input.limit, 1), 100);

    const conditions = [eq(messages.conversationId, input.conversationId)];
    if (input.after !== undefined) conditions.push(gt(messages.seq, input.after));
    if (input.before !== undefined) conditions.push(lt(messages.seq, input.before));

    const rows = await this.deps.db
      .select()
      .from(messages)
      .where(and(...conditions))
      .orderBy(input.after !== undefined ? asc(messages.seq) : desc(messages.seq))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    const dtos = await Promise.all(page.map((row) => this.#toDto(row, input.deviceId)));
    return { messages: dtos, hasMore };
  }

  /** Nachrichten-IDs, die ein Gerät in einer Konversation noch nicht hat. */
  async countSince(conversationId: string, afterSeq: number): Promise<number> {
    const [row] = await this.deps.db
      .select({ value: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), gt(messages.seq, afterSeq)));
    return Number(row?.value ?? 0);
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #toDto(row: MessageRow, deviceId: string): Promise<ChatMessage> {
    const [envelope] = await this.deps.db
      .select({
        ciphertext: messageEnvelopes.ciphertext,
        header: messageEnvelopes.header,
        prekeyMessage: messageEnvelopes.prekeyMessage,
      })
      .from(messageEnvelopes)
      .where(
        and(
          eq(messageEnvelopes.messageId, row.id),
          eq(messageEnvelopes.recipientDeviceId, deviceId),
        ),
      )
      .limit(1);

    const attachmentRows = await this.deps.db
      .select({ attachmentId: messageAttachments.attachmentId })
      .from(messageAttachments)
      .where(eq(messageAttachments.messageId, row.id))
      .orderBy(asc(messageAttachments.position));

    let view: ChatMessage['envelope'] = null;
    if (envelope) {
      view = {
        header: envelope.header,
        ciphertext: toBase64Url(envelope.ciphertext),
        groupPayload: null,
        epoch: row.groupEpoch,
        // X3DH-Initial-Message (opaker Blob) oder explizit null.
        prekeyMessage:
          envelope.prekeyMessage && envelope.prekeyMessage.length > 0
            ? toBase64Url(envelope.prekeyMessage)
            : null,
      };
    } else if (row.groupPayload) {
      view = {
        header: null,
        ciphertext: null,
        groupPayload: toBase64Url(row.groupPayload),
        epoch: row.groupEpoch,
        prekeyMessage: null,
      };
    }

    return {
      id: row.id,
      seq: Number(row.seq),
      conversationId: row.conversationId,
      senderUserId: row.senderUserId,
      senderDeviceId: row.senderDeviceId,
      kind: row.kind as MessageKind,
      replyToMessageId: row.replyToMessageId,
      threadRootId: row.threadRootId,
      createdAt: row.createdAt.toISOString(),
      editedAt: row.editedAt?.toISOString() ?? null,
      attachmentIds: attachmentRows.map((entry) => entry.attachmentId),
      envelope: view,
    };
  }
}

export { and, eq, isNull, ne, inArray, devices, conversationMembers };

function decodeBase64Url(value: string, what = 'Ciphertext'): Uint8Array {
  const parsed = base64UrlSchema.safeParse(value);
  if (!parsed.success) throw ApiError.validation(`${what} ist kein gültiges base64url.`);
  return Buffer.from(parsed.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function toBase64Url(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString('base64url');
}

/** Opaker X3DH-Initial-Message-Blob: base64url-dekodiert; `null`, wenn nicht gesetzt. */
function decodePrekeyMessage(value: string | null | undefined): Buffer | null {
  if (value === undefined || value === null) return null;
  const bytes = Buffer.from(decodeBase64Url(value, 'prekeyMessage'));
  return bytes.length > 0 ? bytes : null;
}
