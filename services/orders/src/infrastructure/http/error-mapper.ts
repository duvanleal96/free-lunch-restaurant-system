import type { ErrorCode } from '@restaurant/contracts';
import {
  BodyParseError,
  errorResponse,
  isDomainError,
  type HttpResponse,
  type Logger,
} from '@restaurant/platform';

const STATUS_BY_CODE: Readonly<Record<string, number>> = {
  INVALID_QUANTITY: 400,
  MISSING_IDEMPOTENCY_KEY: 400,
  // 409: no es culpa del cliente, es simultaneidad. Reintentar resuelve.
  ORDER_IN_PROGRESS: 409,
  INVALID_BODY: 400,
  ORDER_NOT_FOUND: 404,
};

/**
 * Traduce errores de dominio al formato uniforme de la API. Nada que sea una respuesta
 * de negocio puede escaparse como 500 (nota 3 de la spec).
 */
export const toHttpError = (
  error: unknown,
  traceId: string,
  logger: Logger,
): HttpResponse => {
  if (error instanceof BodyParseError) {
    return errorResponse(400, 'INVALID_BODY', error.reason, traceId);
  }
  if (isDomainError(error)) {
    const status = STATUS_BY_CODE[error.code];
    if (status) {
      return errorResponse(status, error.code as ErrorCode, error.message, traceId);
    }
  }
  logger.error('unhandled_error', {
    traceId,
    error: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : undefined,
  });
  return errorResponse(
    500,
    'INTERNAL_ERROR',
    'Ocurrió un problema inesperado. Intenta de nuevo en unos segundos.',
    traceId,
  );
};
