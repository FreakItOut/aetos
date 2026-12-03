import { describe, expect, it } from 'vitest';
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppConfig } from '../../src/config';
import { createS3Client } from '../../src/s3';

function configFor(): AppConfig {
  return {
    s3: {
      endpoint: 'http://localhost:9000',
      publicEndpoint: null,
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

/**
 * Regression: Der AWS-SDK v3 hängt presigned URLs sonst
 * `x-amz-checksum-crc32=AAAAAA==` an (Checksumme des leeren Bodys). SeaweedFS
 * und andere S3-kompatible Anbieter antworten darauf mit `400 BadDigest`.
 */
describe('createS3Client: presigned URLs ohne Body-Checksumme', () => {
  it('PUT-URL enthält keinen x-amz-checksum-Parameter', async () => {
    const client = createS3Client(configFor());
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: 'nexus-files',
        Key: 'files/abc/chunk-0.bin',
        ContentType: 'application/octet-stream',
      }),
      { expiresIn: 900 },
    );

    expect(url).toContain('X-Amz-Signature=');
    expect(url).not.toMatch(/x-amz-checksum/i);
    expect(url).not.toMatch(/x-amz-sdk-checksum-algorithm/i);
  });

  it('GET-URL enthält keinen x-amz-checksum-Parameter', async () => {
    const client = createS3Client(configFor());
    const url = await getSignedUrl(
      client,
      new GetObjectCommand({ Bucket: 'nexus-files', Key: 'files/abc/chunk-0.bin' }),
      { expiresIn: 900 },
    );

    expect(url).toContain('X-Amz-Signature=');
    expect(url).not.toMatch(/x-amz-checksum/i);
  });
});

/**
 * Regression (Mixed Content): Presigned URLs müssen den öffentlichen Endpoint
 * tragen — sonst zeigt eine HTTPS-Seite auf `http://127.0.0.1:19000` oder einen
 * internen Container-Host und der Browser blockt den Transfer.
 */
describe('createS3Client: Endpoint-Override für presigned URLs', () => {
  it('signiert gegen S3_PUBLIC_ENDPOINT, Pfad bleibt /<bucket>/<key>', async () => {
    const client = createS3Client(configFor(), 'https://app.example.com');
    const url = new URL(
      await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: 'nexus-files',
          Key: 'files/abc/chunk-0.bin',
          ContentType: 'application/octet-stream',
        }),
        { expiresIn: 900 },
      ),
    );

    expect(url.origin).toBe('https://app.example.com');
    expect(url.pathname).toBe('/nexus-files/files/abc/chunk-0.bin');
    expect(url.searchParams.get('X-Amz-Signature')).toBeTruthy();
  });

  it('ohne Override bleibt der interne Endpoint', async () => {
    const client = createS3Client(configFor());
    const url = new URL(
      await getSignedUrl(
        client,
        new GetObjectCommand({ Bucket: 'nexus-files', Key: 'files/abc/chunk-0.bin' }),
        { expiresIn: 900 },
      ),
    );

    expect(url.origin).toBe('http://localhost:9000');
    expect(url.pathname).toBe('/nexus-files/files/abc/chunk-0.bin');
  });
});
