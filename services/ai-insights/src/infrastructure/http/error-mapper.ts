import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { AiUnavailableError, InvalidRequestError } from '../../domain/errors.js';
import { describeError, type Logger } from '../observability/logger.js';
import { errorResponse } from './responses.js';

/**
 * CRITERIO-4.4: ninguna falla de IA se propaga como 5xx crudo. Todo termina en
 * `503 AI_UNAVAILABLE` con un mensaje comprensible, o en `400 INVALID_BODY`.
 * El dashboard, que vive en otro servicio, sigue 100 % funcional.
 */
export function toHttpError(
  error: unknown,
  traceId: string,
  logger: Logger,
): APIGatewayProxyStructuredResultV2 {
  if (error instanceof InvalidRequestError) {
    logger.warn('Petición inválida', { traceId, details: error.details });
    return errorResponse(400, 'INVALID_BODY', error.message, traceId);
  }

  if (error instanceof AiUnavailableError) {
    logger.warn('Capacidad de IA no disponible', {
      traceId,
      reason: error.reason,
      ...describeError(error),
    });
    return errorResponse(503, 'AI_UNAVAILABLE', error.message, traceId);
  }

  // Red de seguridad: cualquier fallo inesperado también degrada, nunca rompe.
  logger.error('Fallo inesperado en el servicio de IA', { traceId, ...describeError(error) });
  return errorResponse(
    503,
    'AI_UNAVAILABLE',
    'El asistente de IA no está disponible en este momento.',
    traceId,
  );
}
