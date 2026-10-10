import type { RandomSource } from './random.port.js';

export interface BackoffPolicy {
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly multiplier: number;
  /** Fracción del retardo que se aleatoriza (0 = sin jitter, 1 = jitter completo). */
  readonly jitterRatio: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = Object.freeze({
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  multiplier: 2,
  jitterRatio: 0.5,
});

/**
 * Backoff exponencial con jitter — función pura.
 *
 * `attempt` es 1 para el primer reintento. El jitter evita que N consumidores que
 * fallaron a la vez vuelvan a golpear el mismo recurso en el mismo instante.
 */
export const computeBackoffDelayMs = (
  attempt: number,
  random: RandomSource,
  policy: BackoffPolicy = DEFAULT_BACKOFF,
): number => {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const exponential = policy.baseDelayMs * policy.multiplier ** (safeAttempt - 1);
  const capped = Math.min(exponential, policy.maxDelayMs);
  const jitterSpan = capped * policy.jitterRatio;
  const delay = capped - jitterSpan + random.next() * jitterSpan * 2;
  return Math.round(Math.min(Math.max(delay, 0), policy.maxDelayMs));
};

/** El visibility timeout de SQS se expresa en segundos enteros. */
export const toVisibilitySeconds = (delayMs: number): number =>
  Math.min(Math.max(1, Math.ceil(delayMs / 1000)), 43_200);
