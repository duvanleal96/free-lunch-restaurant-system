import { DomainError } from '@restaurant/platform';

/**
 * CRITERIO-2.4 — fallo de TRANSPORTE con la plaza (5xx, red o timeout de 5 s).
 *
 * Es la contraparte de `quantitySold: 0`: aquello es negocio y esto es infraestructura.
 * Solo este error alimenta el circuit breaker; `quantitySold: 0` jamás lo abre.
 */
export class MarketUnavailableError extends DomainError {
  public readonly code = 'MARKET_UNAVAILABLE';

  public constructor(
    public readonly ingredient: string,
    public readonly attempts: number,
    reason: string,
  ) {
    super(`La plaza no respondió para ${ingredient} tras ${attempts} intentos: ${reason}`, {
      ingredient,
      attempts,
      reason,
    });
  }
}

/** El circuito está abierto: ni se intenta la llamada, el mensaje vuelve a la cola. */
export class MarketCircuitOpenError extends DomainError {
  public readonly code = 'MARKET_CIRCUIT_OPEN';

  public constructor(public readonly ingredient: string) {
    super(`El circuito hacia la plaza está abierto; no se llama por ${ingredient}`, {
      ingredient,
    });
  }
}
