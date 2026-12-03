import { randomBytes, randomUUID } from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppConfig } from '../config';
import { createS3Client } from '../s3';

/**
 * Rauchtest für den (Dev-)Objektspeicher: prüft mit **echtem** S3-kompatiblem
 * Storage (SeaweedFS/MinIO/S3), dass die von der API erzeugten presigned
 * PUT/GET-URLs funktionieren (kein `x-amz-checksum`, 2xx) und die Bytes
 * unverändert zurückkommen.
 *
 *   corepack pnpm --filter @nexus/api exec tsx src/scripts/storage-smoke.ts
 *
 * Env: S3_ENDPOINT/S3_REGION/S3_BUCKET/S3_ACCESS_KEY/S3_SECRET_KEY/
 *      S3_FORCE_PATH_STYLE (Defaults = lokale Dev-Werte, Bucket via infra:storage).
 */

const endpoint = process.env['S3_ENDPOINT'] ?? 'http://localhost:9000';
const bucket = process.env['S3_BUCKET'] ?? 'nexus-files';
const config = {
  s3: {
    endpoint,
    publicEndpoint: process.env['S3_PUBLIC_ENDPOINT'] ?? null,
    region: process.env['S3_REGION'] ?? 'us-east-1',
    bucket,
    accessKey: process.env['S3_ACCESS_KEY'] ?? 'nexus',
    secretKey: process.env['S3_SECRET_KEY'] ?? 'nexus-dev-minio-secret',
    forcePathStyle: (process.env['S3_FORCE_PATH_STYLE'] ?? 'true').toLowerCase() !== 'false',
    presignTtlSeconds: 900,
    maxAttachmentBytes: 4 * 1024 * 1024 * 1024,
  },
} as AppConfig;

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer as ArrayBuffer;
}

async function main(): Promise<void> {
  const client = createS3Client(config);
  const key = `smoke/${randomUUID()}/chunk-0.bin`;
  const payload = randomBytes(4_096);

  console.log(`[storage-smoke] Endpoint ${endpoint}, Bucket ${bucket}`);
  try {
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    throw new Error(
      `Bucket "${bucket}" fehlt oder Endpoint nicht erreichbar. Zuerst: pnpm infra:storage`,
    );
  }

  const putUrl = await getSignedUrl(
    client,
    new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: 'application/octet-stream' }),
    { expiresIn: 300 },
  );
  if (/x-amz-checksum/i.test(putUrl)) {
    throw new Error('presigned PUT enthält unerwartet einen x-amz-checksum-Parameter.');
  }

  const put = await fetch(putUrl, {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: toArrayBuffer(payload),
  });
  if (!put.ok) throw new Error(`PUT fehlgeschlagen: ${put.status} ${await put.text()}`);

  const getUrl = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key }), {
    expiresIn: 300,
  });
  const get = await fetch(getUrl);
  if (!get.ok) throw new Error(`GET fehlgeschlagen: ${get.status} ${await get.text()}`);

  const downloaded = new Uint8Array(await get.arrayBuffer());
  if (downloaded.length !== payload.length) {
    throw new Error(`Größe weicht ab (${downloaded.length} ≠ ${payload.length}).`);
  }
  for (let index = 0; index < payload.length; index += 1) {
    if (downloaded[index] !== payload[index]) {
      throw new Error(`Byte ${index} weicht ab.`);
    }
  }

  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  console.log(`[storage-smoke] OK — presigned PUT/GET 200, ${payload.length} Bytes identisch.`);
}

main().catch((error: unknown) => {
  console.error(
    `\n[storage-smoke] FEHLGESCHLAGEN: ${error instanceof Error ? error.message : error}\n`,
  );
  process.exit(1);
});
