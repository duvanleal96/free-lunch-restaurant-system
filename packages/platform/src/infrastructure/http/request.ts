import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { z } from 'zod';

/** Los headers de Lambda llegan en minúsculas, pero no hay garantía formal. */
export const header = (event: APIGatewayProxyEventV2, name: string): string | undefined => {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(event.headers ?? {})) {
    if (key.toLowerCase() === target && typeof value === 'string') return value;
  }
  return undefined;
};

export const query = (event: APIGatewayProxyEventV2, name: string): string | undefined =>
  event.queryStringParameters?.[name] ?? undefined;

export const rawBody = (event: APIGatewayProxyEventV2): string => {
  if (!event.body) return '';
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body;
};

export class BodyParseError extends Error {
  public constructor(public readonly reason: string) {
    super(reason);
    this.name = 'BodyParseError';
  }
}

/** Parseo + validación Zod del cuerpo. Falla con `BodyParseError`, nunca con un 500. */
export const parseBody = <S extends z.ZodTypeAny>(
  event: APIGatewayProxyEventV2,
  schema: S,
): z.infer<S> => {
  let raw: unknown;
  try {
    raw = JSON.parse(rawBody(event) || '{}');
  } catch {
    throw new BodyParseError('El cuerpo de la petición no es JSON válido');
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new BodyParseError(parsed.error.issues.map((i) => i.message).join('; '));
  }
  return parsed.data as z.infer<S>;
};

export const method = (event: APIGatewayProxyEventV2): string =>
  event.requestContext?.http?.method ?? 'GET';

export const path = (event: APIGatewayProxyEventV2): string => {
  const raw = event.rawPath ?? '/';
  return raw.length > 1 && raw.endsWith('/') ? raw.slice(0, -1) : raw;
};
