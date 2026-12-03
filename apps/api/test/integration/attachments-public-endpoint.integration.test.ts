import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { createHarness, integrationEnabled, type IntegrationHarness } from './harness';

/**
 * Regression (Mixed Content/Loopback): Presigned Upload-/Download-URLs müssen
 * den öffentlichen Endpoint tragen, während HeadObject intern über
 * `S3_ENDPOINT` läuft (In-Process-Stub).
 */
describe.skipIf(!integrationEnabled)('Attachments: presigned URLs über S3_PUBLIC_ENDPOINT', () => {
  let h: IntegrationHarness;

  beforeAll(async () => {
    h = await createHarness({ s3PublicEndpoint: 'https://files.example.com' });
  });

  beforeEach(async () => {
    await h.reset();
  });

  afterAll(async () => {
    await h?.close();
  });

  it('nutzt den Public-Endpoint für PUT/GET, HeadObject bleibt intern', async () => {
    const alice = await h.register('alice');
    const attachmentId = randomUUID();
    const chunkSize = 1_024;
    const chunkCount = 3;
    // Ciphertext-Größen: 2 volle Chunks (1024 + AEAD-Tag) + letzter Teil-Chunk.
    const fullChunk = chunkSize + 16;
    const lastChunk = 500;
    const totalBytes = (chunkCount - 1) * fullChunk + lastChunk;

    const init = await h.post('/api/v1/attachments/init', alice.accessToken, {
      attachmentId,
      chunkSize,
      chunkCount,
      totalBytes,
      ciphertextSha256: Buffer.alloc(32, 1).toString('base64url'),
    });
    expect(init.status, JSON.stringify(init.body)).toBe(201);
    expect(init.body.uploads).toHaveLength(chunkCount);

    for (const upload of init.body.uploads as Array<{ index: number; url: string }>) {
      const url = new URL(upload.url);
      expect(url.origin).toBe('https://files.example.com');
      expect(url.pathname).toBe(`/nexus-files/files/${attachmentId}/chunk-${upload.index}.bin`);

      // Direkt am internen S3 ablegen (der Public-Endpoint ist hier nicht erreichbar).
      await h.s3Client.send(
        new PutObjectCommand({
          Bucket: h.s3.bucket,
          Key: `files/${attachmentId}/chunk-${upload.index}.bin`,
          Body: Buffer.alloc(upload.index === chunkCount - 1 ? lastChunk : fullChunk),
        }),
      );
    }

    // HeadObject (Größenprüfung) läuft über den internen Client → 200.
    const complete = await h.post(
      `/api/v1/attachments/${attachmentId}/complete`,
      alice.accessToken,
    );
    expect(complete.status, JSON.stringify(complete.body)).toBe(200);

    const urls = await h.get(`/api/v1/attachments/${attachmentId}/urls`, alice.accessToken);
    expect(urls.status, JSON.stringify(urls.body)).toBe(200);
    expect(urls.body.downloads).toHaveLength(chunkCount);
    for (const download of urls.body.downloads as Array<{ index: number; url: string }>) {
      const url = new URL(download.url);
      expect(url.origin).toBe('https://files.example.com');
      expect(url.pathname).toBe(`/nexus-files/files/${attachmentId}/chunk-${download.index}.bin`);
      expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
    }
  });
});
