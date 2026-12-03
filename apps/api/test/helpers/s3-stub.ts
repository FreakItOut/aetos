import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Minimaler In-Process-S3 (path-style) für Integrationstests.
 *
 * Er implementiert genau die Operationen, die die API nutzt: PUT (presigned
 * Upload), HEAD (Größenprüfung beim Complete) und GET (presigned Download).
 * Die Signatur wird nicht geprüft — SigV4 erzeugt das AWS SDK, hier zählt
 * nur die Objektablage-Semantik. Damit sind die Tests unabhängig von einem
 * MinIO-Container (Image in CI/Umgebungen ohne Registry-Zugriff nicht ziehbar).
 */
export interface S3Stub {
  endpoint: string;
  bucket: string;
  objects: Map<string, Buffer>;
  close(): Promise<void>;
}

export async function startS3Stub(options: { bucket?: string } = {}): Promise<S3Stub> {
  const bucket = options.bucket ?? 'nexus-files';
  const objects = new Map<string, Buffer>();

  const server: Server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const parts = decodeURIComponent(url.pathname)
      .split('/')
      .filter((part) => part.length > 0);
    const requestBucket = parts.shift() ?? '';
    const key = parts.join('/');

    if (requestBucket !== bucket || key.length === 0) {
      response.statusCode = 404;
      response.end('no such key');
      return;
    }
    const objectKey = key;

    if (request.method === 'PUT') {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        objects.set(objectKey, Buffer.concat(chunks));
        response.statusCode = 200;
        response.setHeader('etag', '"stub"');
        response.end();
      });
      return;
    }

    if (request.method === 'HEAD') {
      const data = objects.get(objectKey);
      if (!data) {
        response.statusCode = 404;
        response.end();
        return;
      }
      response.statusCode = 200;
      response.setHeader('content-length', String(data.length));
      response.setHeader('content-type', 'application/octet-stream');
      response.end();
      return;
    }

    if (request.method === 'GET') {
      const data = objects.get(objectKey);
      if (!data) {
        response.statusCode = 404;
        response.end('no such key');
        return;
      }
      response.statusCode = 200;
      response.setHeader('content-length', String(data.length));
      response.setHeader('content-type', 'application/octet-stream');
      response.end(data);
      return;
    }

    response.statusCode = 405;
    response.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;

  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    bucket,
    objects,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
