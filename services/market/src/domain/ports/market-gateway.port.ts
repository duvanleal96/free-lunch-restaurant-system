import type { Ingredient } from '@restaurant/contracts';

export interface MarketQuote {
  /** Lo que la plaza decidió vender. `0` significa "no disponible" (RN-08). */
  readonly quantitySold: number;
  readonly latencyMs: number;
  /** Intentos de transporte consumidos dentro de la llamada. */
  readonly attempts: number;
}

/**
 * Puerto de la plaza de mercado (ADR-0003).
 *
 * Nunca se hace `fetch` desde un caso de uso: timeout, reintentos y circuit breaker
 * son responsabilidad del adaptador. El caso de uso solo ve una cotización o un error
 * de dominio.
 */
export interface MarketGateway {
  buy(ingredient: Ingredient): Promise<MarketQuote>;
}
