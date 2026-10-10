import { DomainError } from '@restaurant/platform';

/** CRITERIO-1.2: cantidad no entera, menor que 1 o mayor que 500. */
export class InvalidQuantityError extends DomainError {
  public readonly code = 'INVALID_QUANTITY';

  public constructor(received: unknown, reason: string) {
    super(`Cantidad de platos inválida: ${reason}`, { received, reason });
  }
}

/** CRITERIO-1.3: el gerente debe enviar `Idempotency-Key` para que el doble clic no duplique. */
export class MissingIdempotencyKeyError extends DomainError {
  public readonly code = 'MISSING_IDEMPOTENCY_KEY';

  public constructor() {
    super('Falta el header Idempotency-Key');
  }
}

export class OrderNotFoundError extends DomainError {
  public readonly code = 'ORDER_NOT_FOUND';

  public constructor(orderId: string) {
    super(`No existe el pedido ${orderId}`, { orderId });
  }
}
