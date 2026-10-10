import { randomUUID } from 'node:crypto';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import type { ErrorCode } from '@restaurant/contracts';

/**
 * Helpers HTTP sin framework: se construye la respuesta del evento nativo de
 * Lambda Function URL. Express, Fastify y compañía están prohibidos por el reto.
 */
const BASE_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'POST,GET,OPTIONS',
});

export function json(
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: { ...BASE_HEADERS, ...extraHeaders },
    body: JSON.stringify(body),
  };
}

export function errorResponse(
  statusCode: number,
  code: ErrorCode,
  message: string,
  traceId: string,
): APIGatewayProxyStructuredResultV2 {
  return json(statusCode, { error: { code, message, traceId } });
}

export function noContent(): APIGatewayProxyStructuredResultV2 {
  return { statusCode: 204, headers: { ...BASE_HEADERS } };
}

export function traceIdOf(event: APIGatewayProxyEventV2): string {
  return event.requestContext?.requestId ?? randomUUID();
}

/** Devuelve `null` si el cuerpo no es JSON válido. */
export function parseJsonBody(event: APIGatewayProxyEventV2): unknown {
  const raw = event.isBase64Encoded && event.body !== undefined
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;

  if (raw === undefined || raw.trim() === '') return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export function methodOf(event: APIGatewayProxyEventV2): string {
  return event.requestContext?.http?.method ?? 'GET';
}

export function pathOf(event: APIGatewayProxyEventV2): string {
  const path = event.rawPath ?? event.requestContext?.http?.path ?? '/';
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}
