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
