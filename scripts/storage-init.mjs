#!/usr/bin/env node
/**
 * Legt den privaten Bucket für verschlüsselte Datei-Chunks idempotent an.
 *
 * Läuft nach `docker compose --profile storage up -d` (SeaweedFS S3-Gateway)
 * und nutzt dieselben AWS-SDK-Deps wie die API (`apps/api`). Konfiguration über
 * die bekannten `S3_*`-Umgebungsvariablen; Defaults = lokale Dev-Werte.
 *
 *   node scripts/storage-init.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));
const { S3Client, HeadBucketCommand, CreateBucketCommand } = require('@aws-sdk/client-s3');

const endpoint = process.env.S3_ENDPOINT ?? 'http://localhost:9000';
const region = process.env.S3_REGION ?? 'us-east-1';
const bucket = process.env.S3_BUCKET ?? 'nexus-files';
const accessKeyId = process.env.S3_ACCESS_KEY ?? 'nexus';
const secretAccessKey = process.env.S3_SECRET_KEY ?? 'nexus-dev-minio-secret';
const forcePathStyle = (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() !== 'false';

const client = new S3Client({
  endpoint,
  region,
  forcePathStyle,
  credentials: { accessKeyId, secretAccessKey },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isNotFound(error) {
  const status = error?.$metadata?.httpStatusCode;
  return (
    status === 404 ||
    error?.name === 'NotFound' ||
    error?.name === 'NoSuchBucket' ||
    error?.Code === 'NoSuchBucket'
  );
}

async function waitUntilReachable(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      return 'exists';
    } catch (error) {
      if (isNotFound(error)) return 'missing';
      // Noch nicht bereit (Container startet) → erneut versuchen.
      await sleep(1_000);
    }
  }
  throw new Error(`S3-Endpoint ${endpoint} ist nach ${timeoutMs / 1000}s nicht erreichbar.`);
}

async function main() {
  console.log(`[storage] prüfe S3-Endpoint ${endpoint} (Bucket "${bucket}") …`);
  const state = await waitUntilReachable();
  if (state === 'exists') {
    console.log(`[storage] Bucket "${bucket}" existiert bereits.`);
    return;
  }

  try {
    await client.send(new CreateBucketCommand({ Bucket: bucket }));
    console.log(`[storage] Bucket "${bucket}" angelegt (privat).`);
  } catch (error) {
    if (error?.name === 'BucketAlreadyOwnedByYou' || error?.name === 'BucketAlreadyExists') {
      console.log(`[storage] Bucket "${bucket}" existiert bereits.`);
      return;
    }
    throw error;
  }
}

main().catch((error) => {
  console.error(`\n[storage] Initialisierung fehlgeschlagen: ${error?.message ?? error}\n`);
  process.exit(1);
});
