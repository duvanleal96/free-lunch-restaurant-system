import { DomainError } from '@restaurant/platform';
import type { MissingIngredient } from '@restaurant/contracts';

/**
 * RN-06 — stock insuficiente.
 *
 * NO es un error técnico: es la respuesta de negocio a la que se traduce el
 * `ConditionalCheckFailedException` de DynamoDB (nota 3 de la spec, ADR-0004).
 * Jamás debe escaparse como un 500 ni mandar el mensaje a la DLQ.
 */
export class InsufficientStockError extends DomainError {
  public readonly code = 'INSUFFICIENT_STOCK';

  public constructor(
    public readonly dishId: string,
    public readonly missing: readonly MissingIngredient[],
  ) {
    super(
      `Faltan ingredientes para el plato ${dishId}: ${missing
        .map((item) => `${item.ingredient} ×${item.quantity}`)
        .join(', ')}`,
      { dishId, missing },
    );
  }
}

/**
 * La reserva de este plato ya estaba registrada. Ocurre cuando SQS reentrega un
 * `DishCreated` que ya se procesó: es un éxito idempotente, no un fallo (CRITERIO-2.8).
 */
export class ReservationAlreadyExistsError extends DomainError {
  public readonly code = 'RESERVATION_ALREADY_EXISTS';

  public constructor(public readonly dishId: string) {
    super(`El plato ${dishId} ya tenía sus ingredientes reservados`, { dishId });
  }
}

/**
 * Contención sostenida sobre las mismas filas de inventario.
 *
 * Bajo ráfaga, DynamoDB cancela las transacciones con `TransactionConflict`, NO con
 * `ConditionalCheckFailed`. Es un fallo **transitorio**: no significa que falte stock
 * ni que el plato esté mal, solo que otra transacción tocó la misma fila a la vez.
 *
 * Tratarlo como un error técnico cualquiera era la única vía por la que un plato podía
 * acabar en la DLQ, porque RN-08 impide que la falta de stock llegue ahí. El repositorio
 * reintenta con backoff; si aun así no cede, se lanza este error para que el consumer
 * devuelva el mensaje a la cola SIN consumir un intento de `maxReceiveCount`.
 */
export class InventoryContentionError extends DomainError {
  public readonly code = 'INVENTORY_CONTENTION';

  public constructor(
    public readonly operation: string,
    public readonly attempts: number,
  ) {
    super(
      `Contención sostenida en el inventario durante '${operation}' tras ${attempts} intentos`,
      { operation, attempts },
    );
  }
}
