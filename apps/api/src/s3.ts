import { S3Client } from '@aws-sdk/client-s3';
import type { AppConfig } from './config';

/**
 * S3-kompatibler Client für verschlüsselte Datei-Chunks (MinIO/SeaweedFS/S3).
 * `forcePathStyle` ist für MinIO/SeaweedFS nötig; in Cloud-S3 kann es deaktiviert werden.
 *
 * `endpoint` überschreibt den Endpoint aus der Config: Die API hält einen
 * internen Client (`S3_ENDPOINT`, z. B. `http://seaweedfs:8333`) für
 * HeadObject/Bucket-Operationen und einen Presign-Client
 * (`S3_PUBLIC_ENDPOINT`, z. B. `https://app.example.com`), dessen URLs
 * Browser/App aufrufen. Credentials, Path-Style und Checksummen-Verhalten
 * bleiben identisch — nur der Host der signierten URL ändert sich.
 *
 * Checksummen: Der AWS-SDK v3 fügt presigned PUT-URLs sonst standardmäßig
 * `x-amz-checksum-crc32=AAAAAA==` (CRC32 des leeren Bodys) hinzu. S3-kompatible
 * Anbieter wie SeaweedFS beantworten das mit `400 BadDigest`. Mit
 * `WHEN_REQUIRED` signieren wir nur noch Checksummen, wenn der Aufruf sie
 * explizit verlangt — presigned PUT/GET funktionieren dann überall.
 */
export function createS3Client(config: AppConfig, endpoint?: string): S3Client {
  return new S3Client({
    endpoint: endpoint ?? config.s3.endpoint,
    region: config.s3.region,
    forcePathStyle: config.s3.forcePathStyle,
    credentials: {
      accessKeyId: config.s3.accessKey,
      secretAccessKey: config.s3.secretKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}
