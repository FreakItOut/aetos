import { randomBytes } from 'node:crypto';
import { exportJWK, generateKeyPair, importJWK, type JWK } from 'jose';
import { z } from 'zod';

/**
 * Zentrale, Zod-validierte Konfiguration (Quelle: Umgebungsvariablen).
 * Fehlende Secrets werden NUR in Entwicklung/Test flüchtig erzeugt und
 * lautstark angemahnt; in Produktion schlägt der Start fehl.
 */

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);

function booleanish(defaultValue: boolean) {
  return z
    .string()
    .optional()
    .transform((value) =>
      value === undefined ? defaultValue : TRUTHY.has(value.trim().toLowerCase()),
    );
}

function csvList(defaultValue: string[]) {
  return z
    .string()
    .optional()
    .transform((value) =>
      value === undefined
        ? defaultValue
        : value
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
    );
}

/**
 * Optionale absolute HTTP(S)-URL (z. B. öffentlicher S3-Endpoint). Leer/fehlend
 * → `null`; ein abschließender `/` wird entfernt, damit Pfade sauber
 * zusammengesetzt werden. Query/Fragment sind für einen Endpoint unzulässig.
 */
function optionalHttpUrl() {
  return z
    .string()
    .optional()
    .transform((value, ctx) => {
      const trimmed = value?.trim();
      if (!trimmed) return null;
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        ctx.addIssue({ code: 'custom', message: 'muss eine gültige absolute URL sein' });
        return z.NEVER;
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        ctx.addIssue({ code: 'custom', message: 'muss mit http:// oder https:// beginnen' });
        return z.NEVER;
      }
      if (parsed.search || parsed.hash) {
        ctx.addIssue({ code: 'custom', message: 'darf keine Query/Fragment enthalten' });
        return z.NEVER;
      }
      return trimmed.replace(/\/+$/, '');
    });
}

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: booleanish(false),

  /** Öffentliche Basis der API — Clients leiten daraus die WS-URL ab. */
  PUBLIC_API_URL: z.string().url().default('http://localhost:8080'),
  /** Erlaubte Web-Origins (CORS + CSRF-Origin-Check), kommagetrennt.
   *  Default enthält neben Caddy/Dev-Server auch die Tauri-Origins der Desktop-App. */
  WEB_ORIGINS: csvList([
    'https://localhost',
    'http://localhost:5173',
    'tauri://localhost',
    'http://tauri.localhost',
  ]),

  DATABASE_URL: z.string().default('postgres://nexus:nexus-dev-password@localhost:5432/nexus'),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  JWT_PRIVATE_KEY_JWK: z.string().optional(),
  JWT_PUBLIC_KEY_JWK: z.string().optional(),
  JWT_ISSUER: z.string().default('nexus'),
  JWT_AUDIENCE: z.string().default('nexus-clients'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(600),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  SESSION_COOKIE_NAME: z.string().default('nexus_refresh'),
  SESSION_COOKIE_DOMAIN: z.string().optional(),
  /** Standard: Secure-Flag an (außer in lokaler Entwicklung). */
  SESSION_COOKIE_INSECURE: booleanish(false),

  /** Base64-kodierter 32-Byte-Schlüssel für ruhende Server-Geheimnisse (TOTP). */
  SECRETS_ENCRYPTION_KEY: z.string().optional(),

  /**
   * Tokens der lokalen Händler-/Admin-API (mindestens 32 Byte, base64).
   * `MANAGER_TOKEN` und `NEXUS_MANAGER_TOKEN` werden beide akzeptiert;
   * keiner hat Vorrang. Dedupliziert, leere Werte zählen nicht.
   */
  MANAGER_TOKEN: z.string().optional(),
  NEXUS_MANAGER_TOKEN: z.string().optional(),

  WEBAUTHN_RP_ID: z.string().default('localhost'),
  WEBAUTHN_RP_NAME: z.string().default('Nexus'),
  WEBAUTHN_ORIGINS: csvList(['https://localhost', 'http://localhost:5173']),

  RATE_LIMIT_DISABLED: booleanish(false),
  ARGON2_MEMORY_KIB: z.coerce.number().int().min(8192).default(65536),
  ARGON2_TIME_COST: z.coerce.number().int().min(1).max(10).default(3),

  // ── Objektspeicher für verschlüsselte Datei-Chunks (Phase 3) ─────────
  /** Interner Endpoint für Server-Operationen (HeadObject, Bucket-Init). */
  S3_ENDPOINT: z.string().default('http://localhost:9000'),
  /**
   * Öffentlicher Endpoint für **presigned** URLs (Browser/App rufen ihn auf).
   * In HTTPS-Modi same-origin Proxy (z. B. `https://app.example.com`, Pfad
   * `/nexus-files/...`); leer = S3_ENDPOINT wird auch für presigned URLs genutzt.
   */
  S3_PUBLIC_ENDPOINT: optionalHttpUrl(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('nexus-files'),
  S3_ACCESS_KEY: z.string().default('nexus'),
  S3_SECRET_KEY: z.string().default('nexus-dev-minio-secret'),
  S3_FORCE_PATH_STYLE: booleanish(true),
  S3_PRESIGN_TTL_SECONDS: z.coerce
    .number()
    .int()
    .min(60)
    .max(7 * 24 * 3600)
    .default(900),
  MAX_ATTACHMENT_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .default(4 * 1024 * 1024 * 1024),

  // ── Sprachchat/Screen-Sharing (LiveKit, Phase 4) ──────────────────────
  /** WebSocket-URL des SFU, die Clients erhalten (Dev-Default; Prod Pflicht). */
  LIVEKIT_URL: z.string().optional(),
  /** In Produktion Pflicht (Startfehler sonst); Dev-Defaults siehe unten. */
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
  LIVEKIT_TOKEN_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(600),

  // ── Web Push (Anruf-Benachrichtigungen) ───────────────────────────────
  /** Fehlen beide Keys, werden sie beim Start erzeugt und in app_settings abgelegt. */
  NEXUS_VAPID_PUBLIC_KEY: z.string().optional(),
  NEXUS_VAPID_PRIVATE_KEY: z.string().optional(),
  NEXUS_VAPID_SUBJECT: z.string().default('mailto:noreply@nexus.local'),
});

export interface AppConfig {
  env: 'development' | 'test' | 'production';
  host: string;
  port: number;
  logLevel: string;
  trustProxy: boolean;
  publicApiUrl: string;
  webOrigins: string[];
  databaseUrl: string;
  redisUrl: string;
  jwt: {
    privateKeyJwk: JWK;
    publicKeyJwk: JWK;
    issuer: string;
    audience: string;
    accessTokenTtlSeconds: number;
  };
  refreshTokenTtlDays: number;
  sessionCookie: {
    name: string;
    secure: boolean;
    domain: string | undefined;
  };
  secretsEncryptionKey: Buffer;
  /** Leer = Admin-API deaktiviert (nur Dev/Test ohne Token). */
  managerTokens: string[];
  webauthn: {
    rpId: string;
    rpName: string;
    origins: string[];
  };
  rateLimitDisabled: boolean;
  argon2: {
    memoryKib: number;
    timeCost: number;
    parallelism: number;
  };
  s3: {
    endpoint: string;
    /** Endpoint für presigned URLs (`null` = wie `endpoint`). */
    publicEndpoint: string | null;
    region: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
    forcePathStyle: boolean;
    presignTtlSeconds: number;
    maxAttachmentBytes: number;
  };
  livekit: {
    url: string;
    apiKey: string;
    apiSecret: string;
    tokenTtlSeconds: number;
  };
  push: {
    /** Aus Env oder app_settings; leer = Web Push deaktiviert. */
    vapidPublicKey: string | undefined;
    vapidPrivateKey: string | undefined;
    subject: string;
  };
}

/** Dev-Defaults, identisch mit services/livekit/livekit.yaml (nur Entwicklung). */
const LIVEKIT_DEV_KEY = 'devkey';
const LIVEKIT_DEV_SECRET = 'devsecret-nexus-livekit-change-me-32bytes';

export async function loadConfig(env: NodeJS.ProcessEnv = process.env): Promise<AppConfig> {
  const raw = rawEnvSchema.parse(env);
  const warnings: string[] = [];

  const jwt = await resolveJwtPair(
    raw.JWT_PRIVATE_KEY_JWK,
    raw.JWT_PUBLIC_KEY_JWK,
    raw.NODE_ENV,
    warnings,
  );

  let secretsEncryptionKey: Buffer;
  if (raw.SECRETS_ENCRYPTION_KEY) {
    secretsEncryptionKey = Buffer.from(raw.SECRETS_ENCRYPTION_KEY, 'base64');
    if (secretsEncryptionKey.length !== 32) {
      throw new Error('SECRETS_ENCRYPTION_KEY muss 32 Byte (base64-kodiert) lang sein.');
    }
  } else if (raw.NODE_ENV === 'production') {
    throw new Error(
      'SECRETS_ENCRYPTION_KEY ist in Produktion erforderlich ' +
        '(Erzeugung: pnpm --filter @nexus/api keys:generate).',
    );
  } else {
    secretsEncryptionKey = randomBytes(32);
    warnings.push(
      'SECRETS_ENCRYPTION_KEY fehlt — flüchtiger Entwicklungsschlüssel erzeugt. ' +
        'Bereits gespeicherte TOTP-Secrets sind nach einem Neustart unlesbar.',
    );
  }

  const livekitUrl = resolveLivekitUrl(raw.LIVEKIT_URL, raw.NODE_ENV);
  const managerTokens = resolveManagerTokens(
    [
      { name: 'MANAGER_TOKEN', value: raw.MANAGER_TOKEN },
      { name: 'NEXUS_MANAGER_TOKEN', value: raw.NEXUS_MANAGER_TOKEN },
    ],
    raw.NODE_ENV,
    warnings,
  );

  let livekitApiKey: string;
  let livekitApiSecret: string;
  if (raw.LIVEKIT_API_KEY && raw.LIVEKIT_API_SECRET) {
    livekitApiKey = raw.LIVEKIT_API_KEY;
    livekitApiSecret = raw.LIVEKIT_API_SECRET;
  } else if (raw.NODE_ENV === 'production') {
    throw new Error(
      'LIVEKIT_API_KEY/LIVEKIT_API_SECRET sind in Produktion erforderlich ' +
        '(müssen zu services/livekit/livekit.yaml passen).',
    );
  } else {
    livekitApiKey = raw.LIVEKIT_API_KEY ?? LIVEKIT_DEV_KEY;
    livekitApiSecret = raw.LIVEKIT_API_SECRET ?? LIVEKIT_DEV_SECRET;
    warnings.push(
      'LIVEKIT_API_KEY/LIVEKIT_API_SECRET fehlen — Dev-Platzhalter aus ' +
        'services/livekit/livekit.yaml aktiv (nur Entwicklung).',
    );
  }

  if (raw.NODE_ENV === 'production' && !raw.S3_PUBLIC_ENDPOINT) {
    warnings.push(
      'S3_PUBLIC_ENDPOINT fehlt — presigned Datei-URLs nutzen S3_ENDPOINT. ' +
        'In HTTPS-Deployments muss ein same-origin S3-Proxy als Public-Endpoint gesetzt sein.',
    );
  }

  for (const warning of warnings) {
    console.warn(`[config] WARNUNG: ${warning}`);
  }

  return {
    env: raw.NODE_ENV,
    host: raw.HOST,
    port: raw.PORT,
    logLevel: raw.LOG_LEVEL,
    trustProxy: raw.TRUST_PROXY,
    publicApiUrl: raw.PUBLIC_API_URL.replace(/\/+$/, ''),
    webOrigins: raw.WEB_ORIGINS,
    databaseUrl: raw.DATABASE_URL,
    redisUrl: raw.REDIS_URL,
    jwt: {
      privateKeyJwk: jwt.privateKeyJwk,
      publicKeyJwk: jwt.publicKeyJwk,
      issuer: raw.JWT_ISSUER,
      audience: raw.JWT_AUDIENCE,
      accessTokenTtlSeconds: raw.ACCESS_TOKEN_TTL_SECONDS,
    },
    refreshTokenTtlDays: raw.REFRESH_TOKEN_TTL_DAYS,
    sessionCookie: {
      name: raw.SESSION_COOKIE_NAME,
      secure: raw.SESSION_COOKIE_INSECURE ? false : raw.NODE_ENV !== 'development',
      domain: raw.SESSION_COOKIE_DOMAIN,
    },
    secretsEncryptionKey,
    managerTokens,
    webauthn: {
      rpId: raw.WEBAUTHN_RP_ID,
      rpName: raw.WEBAUTHN_RP_NAME,
      origins: raw.WEBAUTHN_ORIGINS,
    },
    rateLimitDisabled: raw.RATE_LIMIT_DISABLED,
    argon2: {
      memoryKib: raw.ARGON2_MEMORY_KIB,
      timeCost: raw.ARGON2_TIME_COST,
      parallelism: 2,
    },
    s3: {
      endpoint: raw.S3_ENDPOINT,
      publicEndpoint: raw.S3_PUBLIC_ENDPOINT,
      region: raw.S3_REGION,
      bucket: raw.S3_BUCKET,
      accessKey: raw.S3_ACCESS_KEY,
      secretKey: raw.S3_SECRET_KEY,
      forcePathStyle: raw.S3_FORCE_PATH_STYLE,
      presignTtlSeconds: raw.S3_PRESIGN_TTL_SECONDS,
      maxAttachmentBytes: raw.MAX_ATTACHMENT_BYTES,
    },
    livekit: {
      url: livekitUrl,
      apiKey: livekitApiKey,
      apiSecret: livekitApiSecret,
      tokenTtlSeconds: raw.LIVEKIT_TOKEN_TTL_SECONDS,
    },
    push: {
      vapidPublicKey: raw.NEXUS_VAPID_PUBLIC_KEY?.trim() || undefined,
      vapidPrivateKey: raw.NEXUS_VAPID_PRIVATE_KEY?.trim() || undefined,
      subject: raw.NEXUS_VAPID_SUBJECT.trim() || 'mailto:noreply@nexus.local',
    },
  };
}

const LIVEKIT_DEV_URL = 'ws://localhost:7880';

const BASE64_TOKEN_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;

/**
 * Manager-Tokens (Admin-API). Jeder gesetzte Wert muss base64 sein und
 * mindestens 32 Byte tragen; beide Env-Namen werden gleichberechtigt
 * akzeptiert. In Produktion ist mindestens einer Pflicht.
 */
function resolveManagerTokens(
  values: Array<{ name: string; value: string | undefined }>,
  nodeEnv: AppConfig['env'],
  warnings: string[],
): string[] {
  const tokens: string[] = [];
  for (const { name, value } of values) {
    const token = value?.trim();
    if (!token) continue;
    if (!BASE64_TOKEN_RE.test(token)) {
      throw new Error(`${name} muss base64-kodiert sein (32 Byte, z. B. openssl rand -base64 32).`);
    }
    const normalized = token.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Buffer.from(normalized, 'base64');
    if (bytes.length < 32) {
      throw new Error(`${name} muss mindestens 32 Byte (base64-kodiert) lang sein.`);
    }
    if (!tokens.includes(token)) tokens.push(token);
  }

  if (tokens.length === 0) {
    if (nodeEnv === 'production') {
      throw new Error(
        'MANAGER_TOKEN (oder NEXUS_MANAGER_TOKEN) ist in Produktion erforderlich ' +
          '(mindestens 32 Byte, base64). Der Manager erzeugt ihn als NEXUS_MANAGER_TOKEN.',
      );
    }
    if (nodeEnv === 'development') {
      warnings.push('MANAGER_TOKEN/NEXUS_MANAGER_TOKEN fehlen — Admin-API ist deaktiviert.');
    }
  }
  return tokens;
}

/**
 * Dev: Default `ws://localhost:7880`. Produktion: `LIVEKIT_URL` ist Pflicht,
 * muss `wss://` sein und darf nicht auf localhost zeigen — die API liefert die
 * URL an Clients aus (TLS i. d. R. über Caddy, z. B. `wss://rtc.example.com`).
 */
function resolveLivekitUrl(value: string | undefined, nodeEnv: AppConfig['env']): string {
  if (nodeEnv !== 'production') return value ?? LIVEKIT_DEV_URL;
  if (!value) {
    throw new Error('LIVEKIT_URL ist in Produktion erforderlich (z. B. wss://rtc.example.com).');
  }
  if (!/^wss:\/\//i.test(value)) {
    throw new Error(
      'LIVEKIT_URL muss in Produktion mit wss:// beginnen (Clients verbinden per WebSocket/TLS).',
    );
  }
  if (isLocalhostUrl(value)) {
    throw new Error('LIVEKIT_URL darf in Produktion nicht auf localhost zeigen.');
  }
  return value;
}

function isLocalhostUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

async function resolveJwtPair(
  privateValue: string | undefined,
  publicValue: string | undefined,
  nodeEnv: AppConfig['env'],
  warnings: string[],
): Promise<{ privateKeyJwk: JWK; publicKeyJwk: JWK }> {
  if (privateValue && publicValue) {
    const privateKeyJwk = JSON.parse(privateValue) as JWK;
    const publicKeyJwk = JSON.parse(publicValue) as JWK;
    // Früh prüfen, ob die JWKs mit EdDSA benutzbar sind.
    await Promise.all([importJWK(privateKeyJwk, 'EdDSA'), importJWK(publicKeyJwk, 'EdDSA')]);
    return { privateKeyJwk, publicKeyJwk };
  }
  if (privateValue || publicValue) {
    throw new Error('JWT_PRIVATE_KEY_JWK und JWT_PUBLIC_KEY_JWK müssen gemeinsam gesetzt werden.');
  }
  if (nodeEnv === 'production') {
    throw new Error(
      'JWT_PRIVATE_KEY_JWK/JWT_PUBLIC_KEY_JWK sind in Produktion erforderlich ' +
        '(Erzeugung: pnpm --filter @nexus/api keys:generate).',
    );
  }
  const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
  warnings.push(
    'JWT-Schlüssel fehlen — flüchtiges Ed25519-Paar erzeugt (nur Entwicklung; ' +
      'alle Tokens werden bei Neustart ungültig).',
  );
  return {
    privateKeyJwk: await exportJWK(privateKey),
    publicKeyJwk: await exportJWK(publicKey),
  };
}
