import { describe, expect, it } from 'vitest';
import { exportJWK, generateKeyPair } from 'jose';
import { loadConfig } from '../../src/config';

async function productionEnv(overrides: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
  return {
    NODE_ENV: 'production',
    LOG_LEVEL: 'silent',
    JWT_PRIVATE_KEY_JWK: JSON.stringify(await exportJWK(privateKey)),
    JWT_PUBLIC_KEY_JWK: JSON.stringify(await exportJWK(publicKey)),
    SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    MANAGER_TOKEN: Buffer.alloc(32, 9).toString('base64'),
    ...overrides,
  };
}

/** Produktions-Env mit gültigen LiveKit-Werten (für Tests anderer Pflichtfelder). */
async function productionManagerEnv(
  overrides: Record<string, string> = {},
): Promise<NodeJS.ProcessEnv> {
  return productionEnv({
    LIVEKIT_URL: 'wss://rtc.example.com',
    LIVEKIT_API_KEY: 'prodkey',
    LIVEKIT_API_SECRET: 'prod-secret-at-least-32-characters-long',
    ...overrides,
  });
}

describe('loadConfig: LIVEKIT_URL', () => {
  it('Produktion ohne LIVEKIT_URL → Startfehler', async () => {
    await expect(loadConfig(await productionEnv())).rejects.toThrow(/LIVEKIT_URL/);
  });

  it('Produktion mit ws:// → Startfehler (wss:// nötig)', async () => {
    await expect(
      loadConfig(await productionEnv({ LIVEKIT_URL: 'ws://rtc.example.com' })),
    ).rejects.toThrow(/wss:\/\//);
  });

  it('Produktion mit wss://localhost → Startfehler', async () => {
    await expect(
      loadConfig(await productionEnv({ LIVEKIT_URL: 'wss://localhost:7880' })),
    ).rejects.toThrow(/localhost/);
  });

  it('Produktion mit wss://<host> ist gültig', async () => {
    const config = await loadConfig(
      await productionEnv({
        LIVEKIT_URL: 'wss://rtc.example.com',
        LIVEKIT_API_KEY: 'prodkey',
        LIVEKIT_API_SECRET: 'prod-secret-at-least-32-characters-long',
      }),
    );
    expect(config.livekit.url).toBe('wss://rtc.example.com');
    expect(config.livekit.apiKey).toBe('prodkey');
  });

  it('Entwicklung nutzt den Dev-Default ws://localhost:7880', async () => {
    const config = await loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    expect(config.livekit.url).toBe('ws://localhost:7880');
    expect(config.livekit.apiKey).toBe('devkey');
    expect(config.livekit.tokenTtlSeconds).toBe(600);
  });
});

describe('loadConfig: S3_PUBLIC_ENDPOINT', () => {
  it('Default ist null (presigned URLs nutzen S3_ENDPOINT)', async () => {
    const config = await loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    expect(config.s3.publicEndpoint).toBeNull();
  });

  it('gültige HTTPS-URL wird übernommen, abschließender Slash entfernt', async () => {
    const config = await loadConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      S3_PUBLIC_ENDPOINT: 'https://app.example.com/',
    });
    expect(config.s3.publicEndpoint).toBe('https://app.example.com');
  });

  it('ungültige URL → Startfehler', async () => {
    await expect(
      loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent', S3_PUBLIC_ENDPOINT: 'kein-url' }),
    ).rejects.toThrow(/gültige absolute URL/);
  });

  it('nicht-http(s)-Schema → Startfehler', async () => {
    await expect(
      loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        S3_PUBLIC_ENDPOINT: 'ftp://files.example.com',
      }),
    ).rejects.toThrow(/http:\/\/ oder https:\/\//);
  });

  it('Query/Fragment → Startfehler', async () => {
    await expect(
      loadConfig({
        NODE_ENV: 'test',
        LOG_LEVEL: 'silent',
        S3_PUBLIC_ENDPOINT: 'https://app.example.com/?token=1',
      }),
    ).rejects.toThrow(/Query\/Fragment/);
  });
});

describe('loadConfig: MANAGER_TOKEN', () => {
  it('Produktion ohne beide Token-Namen → Startfehler', async () => {
    const env = await productionManagerEnv();
    delete env['MANAGER_TOKEN'];
    delete env['NEXUS_MANAGER_TOKEN'];
    await expect(loadConfig(env)).rejects.toThrow(/MANAGER_TOKEN|NEXUS_MANAGER_TOKEN/);
  });

  it('zu kurzer Token → Startfehler', async () => {
    await expect(
      loadConfig(
        await productionManagerEnv({
          MANAGER_TOKEN: Buffer.alloc(16, 1).toString('base64'),
        }),
      ),
    ).rejects.toThrow(/mindestens 32 Byte/);
  });

  it('gültiger Token wird übernommen', async () => {
    const token = Buffer.alloc(32, 3).toString('base64');
    const config = await loadConfig(await productionManagerEnv({ MANAGER_TOKEN: token }));
    expect(config.managerTokens).toEqual([token]);
  });

  it('NEXUS_MANAGER_TOKEN funktioniert als Alias', async () => {
    const token = Buffer.alloc(32, 5).toString('base64');
    const env = await productionManagerEnv();
    delete env['MANAGER_TOKEN'];
    env['NEXUS_MANAGER_TOKEN'] = token;
    const config = await loadConfig(env);
    expect(config.managerTokens).toEqual([token]);
  });

  it('beide gesetzten Tokens werden gleichberechtigt akzeptiert', async () => {
    const primary = Buffer.alloc(32, 7).toString('base64');
    const alias = Buffer.alloc(32, 8).toString('base64');
    const config = await loadConfig(
      await productionManagerEnv({ MANAGER_TOKEN: primary, NEXUS_MANAGER_TOKEN: alias }),
    );
    expect(config.managerTokens).toEqual([primary, alias]);
  });

  it('auch bei gesetztem Alias führt ein ungültiger MANAGER_TOKEN zum Startfehler', async () => {
    const alias = Buffer.alloc(32, 8).toString('base64');
    await expect(
      loadConfig(
        await productionManagerEnv({
          MANAGER_TOKEN: Buffer.alloc(8, 1).toString('base64'),
          NEXUS_MANAGER_TOKEN: alias,
        }),
      ),
    ).rejects.toThrow(/MANAGER_TOKEN/);
  });

  it('Test/Dev ohne Token deaktiviert die Admin-API (leer)', async () => {
    const config = await loadConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
    expect(config.managerTokens).toEqual([]);
  });
});
