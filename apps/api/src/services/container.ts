import type { Pool } from 'pg';
import type { AppConfig } from '../config';
import type { Db } from '../db/client';
import type { RedisClient } from '../redis';
import type { EventBus } from '../ws/pubsub';
import type { AdminService } from './admin-service';
import type { AuditService } from './audit-service';
import type { AttachmentService } from './attachment-service';
import type { AuthService } from './auth-service';
import type { CallsService } from './calls-service';
import type { ConversationService } from './conversation-service';
import type { KeyService } from './key-service';
import type { LivekitService } from './livekit-service';
import type { MessageService } from './message-service';
import type { PresenceService } from './presence-service';
import type { PushService } from './push-service';
import type { SessionService } from './session-service';
import type { SettingsService } from './settings-service';
import type { TotpService } from './totp-service';
import type { UserService } from './user-service';
import type { WebauthnService } from './webauthn-service';
import type { TokenService } from '../lib/tokens';

/** Alle Abhängigkeiten, die Routen und Gateway benötigen. */
export interface AppServices {
  config: AppConfig;
  db: Db;
  pool: Pool;
  redis: RedisClient;
  tokens: TokenService;
  audit: AuditService;
  presence: PresenceService;
  eventBus: EventBus;
  sessions: SessionService;
  settings: SettingsService;
  admin: AdminService;
  totp: TotpService;
  authService: AuthService;
  webauthn: WebauthnService;
  keyService: KeyService;
  userService: UserService;
  conversations: ConversationService;
  calls: CallsService;
  push: PushService;
  messages: MessageService;
  attachments: AttachmentService;
  livekit: LivekitService;
}
