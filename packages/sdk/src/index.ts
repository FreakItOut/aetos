export { ApiClient, ApiError, type ApiClientOptions } from './api';
export { ChatSocket, type ChatSocketOptions, type SocketStatus } from './ws';
export {
  NexusE2EE,
  E2EEError,
  incomingPayloadSchema,
  type NexusE2EEOptions,
  type FileReference,
  type CallKey,
  KEY_BACKUP_PREFIXES,
  type KeyBackupRestoreResult,
  type OutgoingPayload,
  type EncryptForConversationInput,
  type EncryptForConversationResult,
  type DecryptedEvent,
  type E2EEErrorCode,
  type IncomingPayload,
} from './e2ee';
