import type { Ingredient } from '@restaurant/contracts';
import {
  retry,
  type CircuitBreaker,
  type Clock,
  type Logger,
  type RandomSource,
} from '@restaurant/platform';
import { z } from 'zod';
import { MarketCircuitOpenError, MarketUnavailableError } from '../../domain/errors.js';
import type { MarketGateway, MarketQuote } from '../../domain/ports/market-gateway.port.js';

/** Contrato verificado de la plaza: `{ "quantitySold": n }`. */
const MarketResponseSchema = z.object({ quantitySold: z.number().int().nonnegative() });

export interface AlegraMarketOptions {
  readonly baseUrl: string;
  /** Latencia observada 0,34–0,68 s; 5 s deja margen de sobra sin colgar la Lambda. */
  readonly timeoutMs: number;
  /** CRITERIO-2.4: hasta 3 intentos por llamada. */
  readonly maxAttempts: number;
}

class TransportError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'TransportError';
  }
}

/** Códigos de error de red de Node que merecen reintento. */
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ECONNABORTED',
]);

const errorCodeOf = (error: unknown): string | undefined => {
  const candidate = error as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = candidate?.code ?? candidate?.cause?.code;
  return typeof code === 'string' ? code : undefined;
};

/**
 * CRITERIO-2.4 — qué merece reintento.
 *
 * No basta con `instanceof TransportError`: esa clase solo cubre los 5xx, el 429 y
 * un cuerpo inválido, que son los casos en los que la plaza SÍ respondió. Los dos
 * fallos más probables en producción ni siquiera llegan a producir una respuesta:
 *
 *  · **Timeout** — `AbortSignal.timeout` hace que `fetch` rechace con una
 *    `DOMException` llamada `TimeoutError` (o `AbortError` en runtimes antiguos).
 *  · **Caída de red** — por especificación, `fetch` solo rechaza con `TypeError`
 *    cuando falla la red; undici añade el código real en `cause.code`.
 *
 * Dejarlos fuera significaba un único intento en vez de tres, justo cuando más
 * falta hacen los reintentos.
 */
const isRetryableFailure = (error: unknown): boolean => {
  if (error instanceof TransportError) return true;
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return true;
  }
  const code = errorCodeOf(error);
  if (code !== undefined && TRANSIENT_NETWORK_CODES.has(code)) return true;
  // `fetch` reserva `TypeError` para los fallos de red (WHATWG Fetch, §fetch method).
  return error instanceof TypeError;
};

/**
 * Adaptador HTTP de la plaza de mercado.
 *
 * Toda la resiliencia vive aquí: `AbortSignal.timeout`, reintentos con backoff
 * exponencial + jitter y circuit breaker. El caso de uso no sabe nada de esto.
 *
 * Distinción clave del dominio: un `200 { quantitySold: 0 }` es una respuesta
 * **válida** y NO cuenta como fallo para el breaker (RN-08). Solo los 5xx, los errores
 * de red y los timeouts lo alimentan.
 */
export class AlegraMarketGateway implements MarketGateway {
  public constructor(
    private readonly options: AlegraMarketOptions,
    private readonly breaker: CircuitBreaker,
    private readonly random: RandomSource,
    private readonly clock: Clock,
    private readonly logger: Logger,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  public async buy(ingredient: Ingredient): Promise<MarketQuote> {
    if (!this.breaker.canAttempt()) throw new MarketCircuitOpenError(ingredient);

    const url = `${this.options.baseUrl.replace(/\/$/, '')}/buy?ingredient=${encodeURIComponent(
      ingredient,
    )}`;
    const startedAt = this.clock.now().getTime();
    let attempts = 0;

    try {
      const quantitySold = await retry(
        async (attempt) => {
          attempts = attempt;
          const response = await this.fetchImpl(url, {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(this.options.timeoutMs),
          });

          if (response.status >= 500 || response.status === 429) {
            throw new TransportError(`La plaza respondió ${response.status}`);
          }
          if (!response.ok) {
            // 4xx: no se reintenta, pero sigue siendo un fallo de transporte.
            throw new MarketUnavailableError(
              ingredient,
              attempt,
              `respuesta ${response.status}`,
            );
          }

          const parsed = MarketResponseSchema.safeParse(await response.json());
          if (!parsed.success) {
            throw new TransportError('La plaza devolvió un cuerpo inesperado');
          }
          return parsed.data.quantitySold;
        },
        {
          attempts: this.options.maxAttempts,
          random: this.random,
          isRetryable: isRetryableFailure,
          onRetry: (attempt, delayMs) => {
            this.logger.warn('market_retry', { ingredient, attempt, delayMs });
          },
        },
      );

      this.breaker.recordSuccess();
      return {
        quantitySold,
        latencyMs: Math.max(0, this.clock.now().getTime() - startedAt),
        attempts,
      };
    } catch (error) {
      this.breaker.recordFailure();
      if (error instanceof MarketUnavailableError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new MarketUnavailableError(ingredient, attempts || this.options.maxAttempts, reason);
    }
  }
}
