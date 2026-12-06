import Fastify, { type FastifyInstance } from 'fastify';
import type { S3Client } from '@aws-sdk/client-s3';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import type { AppConfig } from './config';
import type { Db } from './db/client';
import { registerErrorHandler } from './plugins/error-handler';
import { registerSecurity } from './plugins/security';
import { authRoutes } from './routes/auth';
import { adminRoutes } from './routes/admin';
import { attachmentsRoutes } from './routes/attachments';
import { callsRoutes } from './routes/calls';
import { conversationsRoutes } from './routes/conversations';
import { devicesRoutes } from './routes/devices';
import { healthRoutes } from './routes/health';
import { keysRoutes } from './routes/keys';
import { keyTransferRoutes } from './routes/key-transfer';
import { meRoutes } from './routes/me';
import { pushRoutes } from './routes/push';
import { rtcRoutes } from './routes/rtc';
import { totpRoutes } from './routes/totp';
import { usersRoutes } from './routes/users';
import { webauthnRoutes } from './routes/webauthn';
import { wsTicketRoutes } from './routes/ws-ticket';
import type { RedisClient } from './redis';
import { AuditService } from './services/audit-service';
import { AdminService } from './services/admin-service';
import { AttachmentService } from './services/attachment-service';
import { AuthService } from './services/auth-service';
import { CallsService, DrizzleCallsRepository } from './services/calls-service';
import type { AppServices } from './services/container';
import { ConversationService } from './services/conversation-service';
import { DeviceNotifier } from './services/device-notifier';
import { KeyService } from './services/key-service';
import { DrizzleKeyTransferRepository, KeyTransferService } from './services/key-transfer-service';
import { LivekitService, type RoomParticipantRemover } from './services/livekit-service';
import { MessageService } from './services/message-service';
import { PresenceService } from './services/presence-service';
import { DrizzlePushStore, PushService } from './services/push-service';
import { SessionService } from './services/session-service';
import { SettingsService } from './services/settings-service';
import { TotpService } from './services/totp-service';
import { UserService } from './services/user-service';
import { WebauthnService } from './services/webauthn-service';
import { EventBus } from './ws/pubsub';
import { registerWsGateway } from './ws/gateway';
import { createS3Client } from './s3';
import { TokenService } from './lib/tokens';
import type { Pool } from 'pg';

export interface BuildAppOptions {
  config: AppConfig;
  db: Db;
  pool: Pool;
  redis: RedisClient;
  /** Eigene Verbindung für SUBSCRIBE (ioredis: nicht teilbar). */
  subscriber: RedisClient;
  /** null = Rate-Limits nur In-Memory (Tests). */
  rateLimitRedis?: RedisClient | null;
  /** Überschreibbar für Tests (In-Process-S3-Stub statt MinIO). */
  s3Client?: S3Client;
  /** Überschreibbar für Tests: Client für presigned URLs (S3_PUBLIC_ENDPOINT). */
  s3PresignClient?: S3Client;
  /** Überschreibbar für Tests (kein echter LiveKit-SFU nötig). */
  roomClient?: RoomParticipantRemover;
}

export interface BuiltApp {
  app: FastifyInstance;
  services: AppServices;
}

/**
 * Baut die Fastify-Instanz vollständig auf — ohne zu lauschen.
 * So können Tests (app.inject) und der echte Server dieselbe Fabrik nutzen.
 */
export async function buildApp(options: BuildAppOptions): Promise<BuiltApp> {
  const { config } = options;

  const app = Fastify({
    logger: {
      level: config.logLevel,
      base: { service: 'nexus-api', env: config.env },
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
        censor: '[redacted]',
      },
    },
    trustProxy: config.trustProxy,
    bodyLimit: 1_048_576,
    requestTimeout: 30_000,
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandler(app);

  const rateLimitRedis =
    options.rateLimitRedis === undefined ? options.redis : options.rateLimitRedis;
  await registerSecurity(app, { config, rateLimitRedis });

  const tokens = await TokenService.create({
    privateKeyJwk: config.jwt.privateKeyJwk,
    publicKeyJwk: config.jwt.publicKeyJwk,
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    ttlSeconds: config.jwt.accessTokenTtlSeconds,
  });

  const audit = new AuditService(options.db, app.log);
  const presence = new PresenceService(options.redis);
  const eventBus = new EventBus(options.redis, options.subscriber, app.log);
  const sessions = new SessionService({
    db: options.db,
    redis: options.redis,
    config,
    tokens,
    audit,
    notifyRevoked: (ids) => eventBus.publishSessionRevoked(ids),
  });
  const settings = new SettingsService({ db: options.db, log: app.log });
  const totp = new TotpService({ db: options.db, config, audit });
  const keyService = new KeyService({ db: options.db, audit, redis: options.redis });
  const keyTransfers = new KeyTransferService({
    repo: new DrizzleKeyTransferRepository(options.db),
    audit,
  });
  const userService = new UserService({ db: options.db, presence });
  const livekitService = new LivekitService({
    config,
    ...(options.roomClient === undefined ? {} : { roomClient: options.roomClient }),
  });
  const conversationService = new ConversationService({
    db: options.db,
    audit,
    livekit: livekitService,
  });
  const pushService = new PushService({
    store: new DrizzlePushStore(options.db),
    keyConfig: {
      vapidPublicKey: config.push.vapidPublicKey,
      vapidPrivateKey: config.push.vapidPrivateKey,
      subject: config.push.subject,
    },
    log: app.log,
  });
  await pushService.initialize();
  const deviceNotifier = new DeviceNotifier({
    events: eventBus,
    push: pushService,
    log: app.log,
  });
  const authService = new AuthService({
    db: options.db,
    redis: options.redis,
    config,
    sessions,
    settings,
    totp,
    audit,
    deviceNotifier,
  });
  const webauthn = new WebauthnService({
    db: options.db,
    redis: options.redis,
    config,
    sessions,
    audit,
    deviceNotifier,
  });
  const callsService = new CallsService({
    repo: new DrizzleCallsRepository(options.db),
    requireMembership: async (userId, conversationId) => {
      await conversationService.requireMembership(userId, conversationId);
    },
    eventBus,
    push: pushService,
    audit,
    log: app.log,
  });
  callsService.startSweeper();
  app.addHook('onClose', async () => {
    callsService.stopSweeper();
  });

  const messageService = new MessageService({
    db: options.db,
    audit,
    conversations: conversationService,
  });
  const s3 = options.s3Client ?? createS3Client(config);
  // Öffentlicher Endpoint nur für presigned URLs: in HTTPS-Modi ein
  // same-origin Proxy, damit keine Mixed-Content-/Loopback-URLs entstehen.
  const s3Presign =
    options.s3PresignClient ??
    (config.s3.publicEndpoint ? createS3Client(config, config.s3.publicEndpoint) : s3);
  const attachmentService = new AttachmentService({
    db: options.db,
    config,
    s3,
    s3Presign,
    audit,
  });
  const admin = new AdminService({
    db: options.db,
    config,
    audit,
    sessions,
    conversations: conversationService,
    settings,
  });

  const services: AppServices = {
    config,
    db: options.db,
    pool: options.pool,
    redis: options.redis,
    tokens,
    audit,
    presence,
    eventBus,
    sessions,
    settings,
    admin,
    totp,
    authService,
    webauthn,
    keyService,
    keyTransfers,
    userService,
    conversations: conversationService,
    calls: callsService,
    push: pushService,
    messages: messageService,
    attachments: attachmentService,
    livekit: livekitService,
  };

  await app.register(healthRoutes(services));
  await app.register(adminRoutes(services), { prefix: '/api/v1/admin' });
  await app.register(authRoutes(services), { prefix: '/api/v1/auth' });
  await app.register(totpRoutes(services), { prefix: '/api/v1/auth/totp' });
  await app.register(webauthnRoutes(services), { prefix: '/api/v1/auth/webauthn' });
  await app.register(keysRoutes(services), { prefix: '/api/v1/keys' });
  await app.register(conversationsRoutes(services), { prefix: '/api/v1/conversations' });
  await app.register(callsRoutes(services), { prefix: '/api/v1' });
  await app.register(pushRoutes(services), { prefix: '/api/v1/push' });
  await app.register(attachmentsRoutes(services), { prefix: '/api/v1/attachments' });
  await app.register(rtcRoutes(services), { prefix: '/api/v1/rtc' });
  await app.register(meRoutes(services), { prefix: '/api/v1' });
  await app.register(keyTransferRoutes(services), { prefix: '/api/v1' });
  await app.register(devicesRoutes(services), { prefix: '/api/v1/devices' });
  await app.register(usersRoutes(services), { prefix: '/api/v1' });
  await app.register(wsTicketRoutes(services), { prefix: '/api/v1/ws' });
  await registerWsGateway(app, services);

  return { app, services };
}
