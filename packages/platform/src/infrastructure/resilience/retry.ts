import type { RandomSource } from '../../domain/random.port.js';
import { computeBackoffDelayMs, DEFAULT_BACKOFF, type BackoffPolicy } from '../../domain/retry-policy.js';
import { sleep } from './sleep.js';

export interface RetryOptions {
  /** Número total de intentos, incluido el primero. CRITERIO-2.4 pide 3. */
  readonly attempts: number;
  readonly policy?: BackoffPolicy;
  readonly random: RandomSource;
  /** Solo se reintenta si devuelve `true`: un 4xx no se reintenta, un 5xx sí. */
  readonly isRetryable?: (error: unknown) => boolean;
  readonly onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
}

/**
 * Reintento con backoff exponencial + jitter (CRITERIO-2.4).
 *
 * Vive en infraestructura a propósito: es el adaptador quien reintenta el transporte,
 * no el caso de uso. El caso de uso solo ve éxito o `UpstreamUnavailableError`.
 */
export const retry = async <T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> => {
  const total = Math.max(1, options.attempts);
  const policy = options.policy ?? DEFAULT_BACKOFF;
  let lastError: unknown;

  for (let attempt = 1; attempt <= total; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (error) {
      lastError = error;
      const retryable = options.isRetryable?.(error) ?? true;
      if (!retryable || attempt === total) break;
      const delayMs = computeBackoffDelayMs(attempt, options.random, policy);
      options.onRetry?.(attempt, delayMs, error);
      await sleep(delayMs);
    }
  }
  throw lastError;
};
