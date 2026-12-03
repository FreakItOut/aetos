import type { FastifyInstance } from 'fastify';
import { ErrorCodes, type ApiErrorBody } from '@nexus/protocol';
import { ApiError } from '../lib/errors';

interface ZodLikeIssue {
  path?: Array<string | number>;
  message?: string;
}

interface ZodLikeError {
  validation?: ZodLikeIssue[];
  issues?: ZodLikeIssue[];
}

/**
 * Übersetzt alle Fehler in das einheitliche ApiErrorBody-Format.
 * Validierungsfehler (Zod via fastify-type-provider-zod) werden zu 400 mit
 * Feldpfaden; alles Unerwartete wird geloggt und als generischer 500
 * beantwortet (nie Stacktraces oder Query-Details an Clients).
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      for (const [name, value] of Object.entries(error.headers)) {
        reply.header(name, value);
      }
      return reply
        .status(error.statusCode)
        .send(body(error.code, error.message, error.details, request.id));
    }

    const zodError = error as unknown as ZodLikeError;
    const issues = zodError.validation ?? zodError.issues;
    if (Array.isArray(issues)) {
      return reply.status(400).send(
        body(
          ErrorCodes.VALIDATION_FAILED,
          'Ungültige Eingabe.',
          issues.map((issue) => ({
            path: issue.path ?? [],
            message: issue.message ?? 'ungültig',
          })),
          request.id,
        ),
      );
    }

    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      const code = (error as { code?: unknown }).code;
      return reply
        .status(statusCode)
        .send(
          body(
            typeof code === 'string'
              ? (code as ApiErrorBody['error']['code'])
              : ErrorCodes.VALIDATION_FAILED,
            messageOf(error),
            undefined,
            request.id,
          ),
        );
    }

    request.log.error({ err: error }, 'unbehandelter Fehler');
    return reply
      .status(500)
      .send(body(ErrorCodes.INTERNAL, 'Interner Serverfehler.', undefined, request.id));
  });

  app.setNotFoundHandler((request, reply) => {
    reply
      .status(404)
      .send(body(ErrorCodes.NOT_FOUND, 'Endpunkt nicht gefunden.', undefined, request.id));
  });
}

function body(
  code: ApiErrorBody['error']['code'],
  message: string,
  details: unknown,
  requestId: string,
): ApiErrorBody {
  return { error: { code, message, requestId, ...(details === undefined ? {} : { details }) } };
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const maybeMessage = (error as { message?: unknown }).message;
    if (typeof maybeMessage === 'string' && maybeMessage.length > 0) return maybeMessage;
    const nested = (error as { error?: { message?: unknown } }).error;
    if (nested && typeof nested.message === 'string' && nested.message.length > 0) {
      return nested.message;
    }
  }
  return 'Ungültige Anfrage.';
}
