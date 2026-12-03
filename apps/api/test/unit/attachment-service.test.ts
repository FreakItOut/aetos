import { describe, expect, it, vi } from 'vitest';
import { HeadObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from '../../src/config';
import type { Db } from '../../src/db/client';
import type { AttachmentRow } from '../../src/db/schema';
import type { AuditService } from '../../src/services/audit-service';
import { AttachmentService } from '../../src/services/attachment-service';
import { createS3Client } from '../../src/s3';

const ATTACHMENT_ID = '0b7f4c1e-8d2a-4f63-9a10-2c5d7e9f1a3b';
const UPLOADER = 'user-1';
const NOW = new Date('2026-01-01T00:00:00.000Z');

function configFor(): AppConfig {
  return {
    s3: {
      endpoint: 'http://localhost:9000',
      publicEndpoint: 'https://app.example.com',
      region: 'us-east-1',
      bucket: 'nexus-files',
      accessKey: 'nexus',
      secretKey: 'nexus-dev-minio-secret',
      forcePathStyle: true,
      presignTtlSeconds: 900,
      maxAttachmentBytes: 4 * 1024 * 1024 * 1024,
    },
  } as AppConfig;
}

function attachmentRow(overrides: Partial<AttachmentRow> = {}): AttachmentRow {
  return {
    id: ATTACHMENT_ID,
    uploaderUserId: UPLOADER,
    uploaderDeviceId: null,
    status: 'complete',
    objectPrefix: `files/${ATTACHMENT_ID}`,
    chunkSize: 1_024,
    chunkCount: 2,
    totalBytes: 1_540,
    ciphertextSha256: Buffer.alloc(32, 1),
    createdAt: NOW,
    completedAt: NOW,
    ...overrides,
  } as AttachmentRow;
}

/**
 * Minimale Drizzle-Attrappe: `select` liefert der Reihe nach die übergebenen
 * Zeilensätze, `insert`/`update` geben das vorgegebene Ergebnis zurück.
 */
function fakeDb(options: {
  selectRows?: unknown[][];
  inserted?: unknown[];
  updated?: unknown[];
}): Db {
  let selectCall = 0;
  return {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => options.selectRows?.[selectCall++] ?? [],
        }),
      }),
    }),
    insert: () => ({
      values: () => ({ returning: async () => options.inserted ?? [] }),
    }),
    update: () => ({
      set: () => ({ where: () => ({ returning: async () => options.updated ?? [] }) }),
    }),
  } as unknown as Db;
}

function fakeAudit(): AuditService {
  return { record: vi.fn(async () => undefined) } as unknown as AuditService;
}

describe('AttachmentService: presigned URLs nutzen S3_PUBLIC_ENDPOINT', () => {
  it('initUpload signiert PUT-URLs gegen den Public-Endpoint', async () => {
    const config = configFor();
    const service = new AttachmentService({
      db: fakeDb({ selectRows: [[]], inserted: [attachmentRow({ status: 'pending' })] }),
      config,
      s3: createS3Client(config),
      s3Presign: createS3Client(config, config.s3.publicEndpoint!),
      audit: fakeAudit(),
    });

    const result = await service.initUpload({
      userId: UPLOADER,
      deviceId: null,
      request: {
        attachmentId: ATTACHMENT_ID,
        chunkSize: 1_024,
        chunkCount: 2,
        totalBytes: 1_540,
        ciphertextSha256: Buffer.alloc(32, 1).toString('base64url'),
      },
    });

    expect(result.uploads).toHaveLength(2);
    for (const upload of result.uploads) {
      const url = new URL(upload.url);
      expect(url.origin).toBe('https://app.example.com');
      expect(url.pathname).toBe(`/nexus-files/files/${ATTACHMENT_ID}/chunk-${upload.index}.bin`);
    }
  });

  it('downloadUrls signiert GET-URLs gegen den Public-Endpoint', async () => {
    const config = configFor();
    const service = new AttachmentService({
      db: fakeDb({ selectRows: [[attachmentRow()]] }),
      config,
      s3: createS3Client(config),
      s3Presign: createS3Client(config, config.s3.publicEndpoint!),
      audit: fakeAudit(),
    });

    const result = await service.downloadUrls(UPLOADER, ATTACHMENT_ID);

    expect(result.downloads).toHaveLength(2);
    for (const download of result.downloads) {
      const url = new URL(download.url);
      expect(url.origin).toBe('https://app.example.com');
      expect(url.pathname).toBe(`/nexus-files/files/${ATTACHMENT_ID}/chunk-${download.index}.bin`);
    }
  });

  it('ohne s3Presign bleibt S3_ENDPOINT die Basis (bisheriges Verhalten)', async () => {
    const config = configFor();
    config.s3.publicEndpoint = null;
    const service = new AttachmentService({
      db: fakeDb({ selectRows: [[]], inserted: [attachmentRow({ status: 'pending' })] }),
      config,
      s3: createS3Client(config),
      audit: fakeAudit(),
    });

    const result = await service.initUpload({
      userId: UPLOADER,
      deviceId: null,
      request: {
        attachmentId: ATTACHMENT_ID,
        chunkSize: 1_024,
        chunkCount: 2,
        totalBytes: 1_540,
        ciphertextSha256: Buffer.alloc(32, 1).toString('base64url'),
      },
    });

    expect(new URL(result.uploads[0]!.url).origin).toBe('http://localhost:9000');
  });

  it('completeUpload prüft Chunk-Größen über den internen Client, nie über den Public-Endpoint', async () => {
    const config = configFor();
    const send = vi.fn(async (command: HeadObjectCommand) => ({
      ContentLength: command.input.Key?.endsWith('chunk-0.bin') ? 1_040 : 500,
    }));
    const internal = { send } as unknown as S3Client;
    const presignSend = vi.fn(async () => {
      throw new Error('Presign-Client darf bei HeadObject nicht genutzt werden');
    });
    const presign = { send: presignSend } as unknown as S3Client;

    const service = new AttachmentService({
      db: fakeDb({
        selectRows: [[attachmentRow({ status: 'pending', completedAt: null })]],
        updated: [attachmentRow()],
      }),
      config,
      s3: internal,
      s3Presign: presign,
      audit: fakeAudit(),
    });

    const completed = await service.completeUpload(UPLOADER, ATTACHMENT_ID);
    expect(completed.status).toBe('complete');
    expect(send).toHaveBeenCalledTimes(2);
    for (const [command] of send.mock.calls) {
      expect(command).toBeInstanceOf(HeadObjectCommand);
      expect(command.input.Bucket).toBe('nexus-files');
      expect(command.input.Key).toMatch(new RegExp(`^files/${ATTACHMENT_ID}/chunk-\\d\\.bin$`));
    }
    expect(presignSend).not.toHaveBeenCalled();
  });
});
