import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { and, eq, isNull } from 'drizzle-orm';
import {
  base64UrlSchema,
  type Attachment,
  type AttachmentUrlsResponse,
  type InitAttachmentRequest,
  type InitAttachmentResponse,
} from '@nexus/protocol';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import {
  attachments,
  conversationMembers,
  messageAttachments,
  messages,
  type AttachmentRow,
} from '../db/schema';
import { ApiError } from '../lib/errors';
import type { AuditService } from './audit-service';

/** AEAD-Overhead pro Chunk (AES-256-GCM Tag). */
const CHUNK_OVERHEAD = 16;
const CONTENT_TYPE = 'application/octet-stream';

/**
 * Verschlüsselte Dateianhänge über S3/MinIO.
 *
 * Der Server empfängt **nur Ciphertext-Chunks** und kennt lediglich
 * Chunk-Anzahl, -Größe und den Ciphertext-Hash. Der File-Key und die
 * Datei-Metadaten (Name, MIME, Thumbnail) reisen ausschließlich im
 * E2EE-Nachrichtenkanal.
 *
 * Autorisierung für Downloads: Uploader oder Mitglied einer Konversation,
 * in der der Anhang über `message_attachments` verknüpft ist.
 */
export class AttachmentService {
  constructor(
    private readonly deps: {
      db: Db;
      config: AppConfig;
      /** Interner Client: HeadObject/Bucket (S3_ENDPOINT). */
      s3: S3Client;
      /**
       * Client für presigned PUT/GET (S3_PUBLIC_ENDPOINT). Fehlt er, wird
       * `s3` genutzt (bisheriges Verhalten ohne Public-Endpoint).
       */
      s3Presign?: S3Client;
      audit: AuditService;
    },
  ) {}

  async initUpload(input: {
    userId: string;
    deviceId: string | null;
    request: InitAttachmentRequest;
  }): Promise<InitAttachmentResponse> {
    const { chunkSize, chunkCount, totalBytes, ciphertextSha256 } = input.request;

    if (totalBytes > this.deps.config.s3.maxAttachmentBytes) {
      throw ApiError.validation('Datei überschreitet das erlaubte Limit.');
    }
    const fullChunks = chunkCount - 1;
    const encryptedFullChunk = chunkSize + CHUNK_OVERHEAD;
    const lastChunk = totalBytes - fullChunks * encryptedFullChunk;
    if (lastChunk < CHUNK_OVERHEAD + 1 || lastChunk > encryptedFullChunk) {
      throw ApiError.validation(
        'Chunk-Größe und Gesamtgröße sind inkonsistent (Chunk-Anzahl oder -Größe prüfen).',
      );
    }

    const sha256 = decodeSha256(ciphertextSha256);
    const id = input.request.attachmentId;
    const objectPrefix = `files/${id}`;

    const [existing] = await this.deps.db
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.id, id))
      .limit(1);
    if (existing) {
      throw ApiError.conflict('Diese Attachment-ID ist bereits vergeben.');
    }

    const [created] = await this.deps.db
      .insert(attachments)
      .values({
        id,
        uploaderUserId: input.userId,
        uploaderDeviceId: input.deviceId,
        status: 'pending',
        objectPrefix,
        chunkSize,
        chunkCount,
        totalBytes,
        ciphertextSha256: Buffer.from(sha256),
      })
      .returning();
    if (!created) throw ApiError.internal('Anhang konnte nicht angelegt werden.');

    const expiresIn = this.deps.config.s3.presignTtlSeconds;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const uploads = await Promise.all(
      Array.from({ length: chunkCount }, async (_, index) => ({
        index,
        url: await this.#presignPut(
          objectPrefix,
          index,
          index === chunkCount - 1 ? lastChunk : encryptedFullChunk,
          expiresIn,
        ),
        expiresAt,
      })),
    );

    return { attachment: toAttachmentDto(created), uploads };
  }

  async completeUpload(userId: string, attachmentId: string): Promise<Attachment> {
    const row = await this.#load(attachmentId);
    if (row.uploaderUserId !== userId) {
      throw ApiError.forbidden('Nur der Uploader kann den Upload abschließen.');
    }
    if (row.status === 'complete') return toAttachmentDto(row);

    const fullChunks = row.chunkCount - 1;
    const encryptedFullChunk = row.chunkSize + CHUNK_OVERHEAD;
    for (let index = 0; index < row.chunkCount; index += 1) {
      const expected =
        index === row.chunkCount - 1
          ? row.totalBytes - fullChunks * encryptedFullChunk
          : encryptedFullChunk;
      let length: number | undefined;
      try {
        const head = await this.deps.s3.send(
          new HeadObjectCommand({
            Bucket: this.deps.config.s3.bucket,
            Key: `${row.objectPrefix}/chunk-${index}.bin`,
          }),
        );
        length = head.ContentLength;
      } catch {
        throw ApiError.validation(`Chunk ${index} fehlt im Objektspeicher.`);
      }
      if (length !== expected) {
        throw ApiError.validation(
          `Chunk ${index} hat die falsche Größe (erwartet ${expected}, gefunden ${length ?? 'unbekannt'}).`,
        );
      }
    }

    const [updated] = await this.deps.db
      .update(attachments)
      .set({ status: 'complete', completedAt: new Date() })
      .where(eq(attachments.id, attachmentId))
      .returning();
    if (!updated) throw ApiError.internal('Anhang konnte nicht abgeschlossen werden.');

    await this.deps.audit.record({
      action: 'attachment.uploaded',
      actorUserId: userId,
      target: attachmentId,
      meta: { chunkCount: row.chunkCount, totalBytes: row.totalBytes },
    });
    return toAttachmentDto(updated);
  }

  async downloadUrls(viewerUserId: string, attachmentId: string): Promise<AttachmentUrlsResponse> {
    const row = await this.#load(attachmentId);
    await this.#requireDownloadAccess(viewerUserId, row);
    if (row.status !== 'complete') {
      throw ApiError.validation('Anhang ist noch nicht vollständig hochgeladen.');
    }

    const expiresIn = this.deps.config.s3.presignTtlSeconds;
    const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
    const downloads = await Promise.all(
      Array.from({ length: row.chunkCount }, async (_, index) => ({
        index,
        url: await getSignedUrl(
          this.#presignClient(),
          new GetObjectCommand({
            Bucket: this.deps.config.s3.bucket,
            Key: `${row.objectPrefix}/chunk-${index}.bin`,
            ResponseContentType: CONTENT_TYPE,
          }),
          { expiresIn },
        ),
        expiresAt,
      })),
    );
    return { attachment: toAttachmentDto(row), downloads };
  }

  async getAttachmentForViewer(viewerUserId: string, attachmentId: string): Promise<Attachment> {
    const row = await this.#load(attachmentId);
    await this.#requireDownloadAccess(viewerUserId, row);
    return toAttachmentDto(row);
  }

  // ── Intern ─────────────────────────────────────────────────────────────

  async #load(attachmentId: string): Promise<AttachmentRow> {
    const [row] = await this.deps.db
      .select()
      .from(attachments)
      .where(eq(attachments.id, attachmentId))
      .limit(1);
    if (!row) throw ApiError.notFound('Anhang nicht gefunden.');
    return row;
  }

  async #requireDownloadAccess(viewerUserId: string, row: AttachmentRow): Promise<void> {
    if (row.uploaderUserId === viewerUserId) return;
    const [hit] = await this.deps.db
      .select({ messageId: messageAttachments.messageId })
      .from(messageAttachments)
      .innerJoin(messages, eq(messages.id, messageAttachments.messageId))
      .innerJoin(
        conversationMembers,
        eq(conversationMembers.conversationId, messages.conversationId),
      )
      .where(
        and(
          eq(messageAttachments.attachmentId, row.id),
          eq(conversationMembers.userId, viewerUserId),
          isNull(conversationMembers.leftAt),
        ),
      )
      .limit(1);
    if (!hit) throw ApiError.forbidden('Kein Zugriff auf diesen Anhang.');
  }

  async #presignPut(
    objectPrefix: string,
    index: number,
    contentLength: number,
    expiresIn: number,
  ): Promise<string> {
    return getSignedUrl(
      this.#presignClient(),
      new PutObjectCommand({
        Bucket: this.deps.config.s3.bucket,
        Key: `${objectPrefix}/chunk-${index}.bin`,
        ContentType: CONTENT_TYPE,
        ContentLength: contentLength,
      }),
      { expiresIn },
    );
  }

  /**
   * Presigned URLs müssen für den Client erreichbar sein: In HTTPS-Modi ist
   * das der same-origin Proxy (`S3_PUBLIC_ENDPOINT`), nie der interne
   * Container-/Loopback-Host. HeadObject bleibt bewusst beim internen Client.
   */
  #presignClient(): S3Client {
    return this.deps.s3Presign ?? this.deps.s3;
  }
}

export function toAttachmentDto(row: AttachmentRow): Attachment {
  return {
    id: row.id,
    status: row.status as Attachment['status'],
    chunkSize: row.chunkSize,
    chunkCount: row.chunkCount,
    totalBytes: Number(row.totalBytes),
    ciphertextSha256: toBase64Url(row.ciphertextSha256),
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

function decodeSha256(value: string): Uint8Array {
  const parsed = base64UrlSchema.safeParse(value);
  if (!parsed.success) throw ApiError.validation('ciphertextSha256 ist kein gültiges base64url.');
  const bytes = Buffer.from(parsed.data.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (bytes.length !== 32) {
    throw ApiError.validation('ciphertextSha256 muss 32 Byte lang sein.');
  }
  return new Uint8Array(bytes);
}

function toBase64Url(bytes: Uint8Array | Buffer): string {
  return Buffer.from(bytes).toString('base64url');
}
