/**
 * Maschinenlesbare Fehlercodes der API. Clients verzweigen auf `code`,
 * nicht auf HTTP-Status oder Meldungstexte.
 */
export const ErrorCodes = {
  VALIDATION_FAILED: 'validation_failed',
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  NOT_FOUND: 'not_found',
  CONFLICT: 'conflict',
  RATE_LIMITED: 'rate_limited',
  WEAK_PASSWORD: 'weak_password',
  INVALID_CREDENTIALS: 'invalid_credentials',
  MFA_REQUIRED: 'mfa_required',
  MFA_INVALID: 'mfa_invalid',
  MFA_NOT_ENABLED: 'mfa_not_enabled',
  MFA_ALREADY_ENABLED: 'mfa_already_enabled',
  REFRESH_REUSE: 'refresh_reuse',
  REFRESH_ROTATED: 'refresh_rotated',
  SESSION_REVOKED: 'session_revoked',
  PASSKEY_ERROR: 'passkey_error',
  PASSKEY_UNKNOWN: 'passkey_unknown',
  DEVICE_REVOKED: 'device_revoked',
  ACCOUNT_DISABLED: 'account_disabled',
  REGISTRATION_CLOSED: 'registration_closed',
  MANAGER_UNAUTHORIZED: 'manager_unauthorized',
  SERVICE_UNAVAILABLE: 'service_unavailable',
  INTERNAL: 'internal',
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}
