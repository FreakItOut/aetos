import { ErrorCodes, type ErrorCode } from '@nexus/protocol';

/**
 * Einheitlicher API-Fehler. Wird vom zentralen Error-Handler in eine
 * `ApiErrorBody`-Antwort übersetzt (siehe plugins/error-handler.ts).
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details: unknown;
  /** Optionale HTTP-Antwort-Header (z. B. `Retry-After` bei 429). */
  readonly headers: Record<string, string>;

  constructor(
    code: ErrorCode,
    statusCode: number,
    message: string,
    details?: unknown,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    this.headers = headers ?? {};
  }

  static validation(message: string, details?: unknown): ApiError {
    return new ApiError(ErrorCodes.VALIDATION_FAILED, 400, message, details);
  }

  static unauthorized(message = 'Nicht angemeldet.'): ApiError {
    return new ApiError(ErrorCodes.UNAUTHORIZED, 401, message);
  }

  static forbidden(message = 'Nicht erlaubt.'): ApiError {
    return new ApiError(ErrorCodes.FORBIDDEN, 403, message);
  }

  static notFound(message = 'Nicht gefunden.'): ApiError {
    return new ApiError(ErrorCodes.NOT_FOUND, 404, message);
  }

  static conflict(message: string, details?: unknown): ApiError {
    return new ApiError(ErrorCodes.CONFLICT, 409, message, details);
  }

  static internal(message = 'Interner Serverfehler.'): ApiError {
    return new ApiError(ErrorCodes.INTERNAL, 500, message);
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

/** Postgres "unique_violation" */
export function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}
