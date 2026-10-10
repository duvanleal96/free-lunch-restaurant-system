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

/**
 * Dos peticiones simultáneas con la MISMA `Idempotency-Key`: otra ya reclamó la clave
 * pero su pedido todavía no es visible.
 *
 * Antes, la perdedora liberaba una clave que NO era suya y creaba su propio pedido:
 * el resultado era un duplicado, justo bajo la condición de carrera que la idempotencia
 * dice proteger (CRITERIO-1.3). Los tests unitarios no lo veían porque ejecutan las
 * peticiones en secuencia.
 *
 * Ahora la perdedora no toca la clave ajena y responde 409: el cliente reintenta y
 * recibe el pedido de la ganadora.
 */
export class OrderInProgressError extends DomainError {
  public readonly code = 'ORDER_IN_PROGRESS';

  public constructor(public readonly idempotencyKey: string) {
    super('Ya hay un pedido en curso con esa clave. Reintenta en un momento.', {
      idempotencyKey,
    });
  }
}
