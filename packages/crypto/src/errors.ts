export type CryptoErrorCode =
  | 'invalid_key'
  | 'invalid_signature'
  | 'invalid_message'
  | 'authentication_failed'
  | 'skipped_limit'
  | 'unknown_epoch'
  | 'unknown_sender_key'
  | 'replay'
  | 'state_error'
  | 'unsupported_version'
  | 'missing_prekey';

/** Fehler aus dem E2EE-Kern — bewusst ohne interne Details in der Message. */
export class CryptoError extends Error {
  readonly code: CryptoErrorCode;

  constructor(code: CryptoErrorCode, message: string) {
    super(message);
    this.name = 'CryptoError';
    this.code = code;
  }
}

export function fail(code: CryptoErrorCode, message: string): never {
  throw new CryptoError(code, message);
}
