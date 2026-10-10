import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { InsufficientStockError, InventoryContentionError } from '../src/domain/errors.js';
import { DynamoInventoryRepository } from '../src/infrastructure/persistence/dynamo-inventory.repository.js';

/**
 * Contención bajo ráfaga.
 *
 * Estos tests cubren el punto ciego estructural de la suite: el repositorio EN MEMORIA
 * no puede producir `TransactionConflict`, así que el famoso test de "100 reservas
 * concurrentes" jamás habría visto este fallo. Aquí se prueba el adaptador REAL contra
 * un cliente falso que sí lo produce.
 *
 * Por qué importa: RN-08 impide que la falta de stock mande un plato a la DLQ, así que
 * las excepciones técnicas eran el ÚNICO camino por el que un plato podía perderse.
 */

/** `jitterRatio: 1` con `next() === 0` hace el backoff instantáneo: tests sin esperas. */
const noJitter = { next: () => 0 };

const build = (send: ReturnType<typeof vi.fn>) =>
  new DynamoInventoryRepository(
    { send } as unknown as DynamoDBDocumentClient,
    'inventory',
    noJitter,
  );

const canceled = (codes: Array<{ Code: string; Item?: Record<string, unknown> }>) =>
  new TransactionCanceledException({
    message: 'Transaction cancelled',
    $metadata: {},
    CancellationReasons: codes as never,
  });

const CONFLICT = { Code: 'TransactionConflict' };
const NONE = { Code: 'None' };
const CCF = { Code: 'ConditionalCheckFailed' };

const reservation = {
  dishId: 'dish-1',
  orderId: 'order-1',
  items: [
    { ingredient: 'meat' as const, quantity: 1 },
    { ingredient: 'cheese' as const, quantity: 1 },
  ],
  reservedAt: '2026-01-01T00:00:00.000Z',
};

describe('reserve bajo contención (TransactionConflict)', () => {
  it('retries a TransactionConflict and succeeds without surfacing it', async () => {
    // GIVEN una transacción que choca una vez y luego pasa
    const send = vi
      .fn()
      .mockRejectedValueOnce(canceled([CONFLICT, NONE, NONE]))
      .mockResolvedValue({});

    // WHEN se reserva
    await build(send).reserve(reservation);

    // THEN se reintentó y la contención nunca llegó al caso de uso
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('raises InventoryContentionError when the conflict never clears', async () => {
    // GIVEN contención sostenida
    const send = vi.fn().mockRejectedValue(canceled([CONFLICT, NONE, NONE]));

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN se agota el reintento y el error es transitorio, no de negocio
    await expect(attempt).rejects.toBeInstanceOf(InventoryContentionError);
  });

  it('never retries a business failure: insufficient stock answers on the first try', async () => {
    // GIVEN stock insuficiente, que NO es contención
    const send = vi
      .fn()
      .mockRejectedValue(canceled([{ ...CCF, Item: { quantity: { N: '0' } } }, NONE, NONE]));

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN responde de negocio sin gastar reintentos
    await expect(attempt).rejects.toBeInstanceOf(InsufficientStockError);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('restock bajo throttling', () => {
  it('retries a throttled restock so a paid purchase is never lost', async () => {
    // GIVEN DynamoDB devolviendo throttling una vez
    const throttled = Object.assign(new Error('slow down'), { name: 'ThrottlingException' });
    const send = vi.fn().mockRejectedValueOnce(throttled).mockResolvedValue({});

    // WHEN se repone lo ya comprado a la plaza
    await build(send).restock('tomato', 4, '2026-01-01T00:00:00.000Z');

    // THEN se reintentó: el dinero gastado no se pierde
    expect(send).toHaveBeenCalledTimes(2);
  });
});

describe('compensate no debe fugar inventario', () => {
  const withReservation = (sendAfterGet: ReturnType<typeof vi.fn>) => {
    const send = vi.fn().mockImplementationOnce(async () => ({
      Item: {
        ingredient: 'RESERVATION#dish-1',
        dishId: 'dish-1',
        orderId: 'order-1',
        items: reservation.items,
        reservedAt: reservation.reservedAt,
      },
    }));
    send.mockImplementation(sendAfterGet);
    return send;
  };

  it('propagates a TransactionConflict instead of reporting a successful compensation', async () => {
    // GIVEN contención sostenida al devolver los ingredientes
    const send = withReservation(
      vi.fn().mockRejectedValue(canceled([CONFLICT, CONFLICT, NONE])),
    );

    // WHEN se compensa
    const attempt = build(send).compensate('dish-1', '2026-01-01T00:00:00.000Z');

    // THEN NO devuelve [] como si todo hubiera ido bien: eso fugaba inventario en
    // silencio, porque los ingredientes nunca volvían y nadie se enteraba
    await expect(attempt).rejects.toBeInstanceOf(InventoryContentionError);
  });

  it('reports an empty compensation only when another consumer got there first', async () => {
    // GIVEN el Delete de la reserva con su condición fallida: ya compensó otro
    const send = withReservation(vi.fn().mockRejectedValue(canceled([NONE, NONE, CCF])));

    // WHEN se compensa
    const result = await build(send).compensate('dish-1', '2026-01-01T00:00:00.000Z');

    // THEN no hay nada que devolver y no es un error
    expect(result).toEqual([]);
  });
});
