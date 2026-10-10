import type { z } from 'zod';
import { ApiErrorSchema, type ErrorCode } from '@restaurant/contracts';
import { ERROR_MESSAGE_ES } from '@/lib/labels';

/**
 * Cliente HTTP tipado. Es la ÚNICA capa autorizada a usar `fetch`:
 * los componentes jamás llaman a la red y los hooks delegan aquí.
 */

const DEFAULT_TIMEOUT_MS = 8000;

/** Error de API ya traducido a algo que el gerente puede entender. */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE';

  constructor(
    message: string,
    status: number,
    code: ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE',
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

export interface RequestOptions<TSchema extends z.ZodTypeAny> {
  readonly baseUrl: string;
  readonly path: string;
  readonly schema: TSchema;
  readonly method?: 'GET' | 'POST';
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export async function request<TSchema extends z.ZodTypeAny>(
  options: RequestOptions<TSchema>,
): Promise<z.infer<TSchema>> {
  const { baseUrl, path, schema, method = 'GET', body, headers, timeoutMs } = options;

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    // Red caída, DNS, CORS o timeout: para el gerente es siempre "no hay conexión".
    throw new ApiRequestError('No hay conexión con el restaurante.', 0, 'NETWORK_ERROR');
  }

  const payload: unknown = await response.json().catch(() => null);

  if (!response.ok) {
    throw toApiRequestError(payload, response.status);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiRequestError(
      'Recibimos una respuesta que no pudimos interpretar. Lo reintentaremos solos.',
      response.status,
      'INVALID_RESPONSE',
    );
  }
  return parsed.data;
}

function toApiRequestError(payload: unknown, status: number): ApiRequestError {
  const parsed = ApiErrorSchema.safeParse(payload);
  if (parsed.success) {
    const { code } = parsed.data.error;
    return new ApiRequestError(ERROR_MESSAGE_ES[code], status, code);
  }
  return new ApiRequestError(
    'El restaurante no pudo atender la solicitud. Se reintentará automáticamente.',
    status,
    'INTERNAL_ERROR',
  );
}

/** `Idempotency-Key` (UUID v4) — garantiza que un doble clic cree un solo pedido. */
export function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  // Respaldo para navegadores sin `crypto.randomUUID` (contextos no seguros).
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
