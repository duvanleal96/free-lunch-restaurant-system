import type { APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { ErrorCode } from '@restaurant/contracts';

export type HttpResponse = APIGatewayProxyStructuredResultV2;

const BASE_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

/**
 * Respuesta JSON sin framework HTTP: es una función pura `(status, body) → objeto`
 * que Lambda serializa. Esta es toda la "capa HTTP" que necesita el reto.
 */
export const json = (
  statusCode: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): HttpResponse => ({
  statusCode,
  headers: { ...BASE_HEADERS, ...headers },
  body: JSON.stringify(body),
});

export const noBody = (
  statusCode: number,
  headers: Readonly<Record<string, string>> = {},
): HttpResponse => ({
  statusCode,
  headers: { ...BASE_HEADERS, ...headers },
  body: '',
});

/** Formato uniforme de error de toda la API (spec §2). */
export const errorResponse = (
  statusCode: number,
  code: ErrorCode,
  message: string,
  traceId: string,
): HttpResponse => json(statusCode, { error: { code, message, traceId } });
