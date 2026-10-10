import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import { InsufficientStockError, ReservationAlreadyExistsError } from '../src/domain/errors.js';
import { DynamoInventoryRepository } from '../src/infrastructure/persistence/dynamo-inventory.repository.js';

/**
 * Pruebas del repositorio REAL contra un cliente falso: no hay DynamoDB, pero se verifica
 * lo que la spec exige del adaptador (nota 2: UNA `TransactWriteItems`, no N `UpdateItem`)
 * y cómo traduce `CancellationReasons` a respuestas de negocio (nota 3).
 */
const build = (send: ReturnType<typeof vi.fn>) =>
  new DynamoInventoryRepository({ send } as unknown as DynamoDBDocumentClient, 'inventory');

const reservation = {
  dishId: 'dish-1',
  orderId: 'order-1',
  items: [
    { ingredient: 'meat' as const, quantity: 1 },
    { ingredient: 'cheese' as const, quantity: 1 },
  ],
  reservedAt: '2026-01-01T00:00:00.000Z',
};

const canceled = (codes: Array<{ Code: string; Item?: Record<string, unknown> }>) =>
  new TransactionCanceledException({
    message: 'Transaction cancelled',
    $metadata: {},
    CancellationReasons: codes as never,
  });

describe('DynamoInventoryRepository.reserve', () => {
  it('reserves every ingredient in a single TransactWriteItems call', async () => {
    // GIVEN un cliente que acepta la transacción
    const send = vi.fn().mockResolvedValue({});

    // WHEN se reserva un plato de 2 ingredientes
    await build(send).reserve(reservation);

    // THEN hubo UNA sola llamada con 2 Update + 1 Put de la reserva (RN-12)
    expect({
      calls: send.mock.calls.length,
      items: send.mock.calls[0]?.[0].input.TransactItems.length,
    }).toEqual({ calls: 1, items: 3 });
  });

  it('guards every discount with a condition so the stock can never go negative', async () => {
    // GIVEN un cliente que acepta la transacción
    const send = vi.fn().mockResolvedValue({});

    // WHEN se reserva
    await build(send).reserve(reservation);

    // THEN cada Update lleva ConditionExpression quantity >= :needed (RN-06)
    const updates = (send.mock.calls[0]?.[0].input.TransactItems as Array<{ Update?: { ConditionExpression: string } }>)
      .flatMap((item) => (item.Update ? [item.Update.ConditionExpression] : []));
    expect(updates).toEqual([
      'attribute_exists(ingredient) AND quantity >= :needed',
      'attribute_exists(ingredient) AND quantity >= :needed',
    ]);
  });

  it('never reads then writes: the discount is an in-place decrement', async () => {
    // GIVEN un cliente que acepta la transacción
    const send = vi.fn().mockResolvedValue({});

    // WHEN se reserva
    await build(send).reserve(reservation);

    // THEN la expresión resta sobre el valor almacenado (sin read-modify-write)
    const first = send.mock.calls[0]?.[0].input.TransactItems[0].Update.UpdateExpression as string;
    expect(first).toContain('quantity = quantity - :needed');
  });

  it('records the reservation with attribute_not_exists so a replay cannot discount twice', async () => {
    // GIVEN un cliente que acepta la transacción
    const send = vi.fn().mockResolvedValue({});

    // WHEN se reserva
    await build(send).reserve(reservation);

    // THEN el Put de la reserva es condicional
    const put = send.mock.calls[0]?.[0].input.TransactItems[2].Put;
    expect(put.ConditionExpression).toBe('attribute_not_exists(ingredient)');
  });

  it('maps a failed stock condition to InsufficientStockError with the exact shortfall', async () => {
    // GIVEN que meat tiene 0 unidades (ConditionalCheckFailed con el ítem viejo) y cheese está bien
    const send = vi.fn().mockRejectedValue(
      canceled([
        { Code: 'ConditionalCheckFailed', Item: { ingredient: { S: 'meat' }, quantity: { N: '0' } } },
        { Code: 'None' },
        { Code: 'None' },
      ]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN el error de negocio lista solo meat ×1
    await expect(attempt).rejects.toMatchObject({
      code: 'INSUFFICIENT_STOCK',
      missing: [{ ingredient: 'meat', quantity: 1 }],
    });
  });

  it('computes a partial shortfall from the stock reported by DynamoDB', async () => {
    // GIVEN una receta que pide 3 de meat cuando solo hay 1
    const send = vi.fn().mockRejectedValue(
      canceled([
        { Code: 'ConditionalCheckFailed', Item: { ingredient: { S: 'meat' }, quantity: { N: '1' } } },
        { Code: 'None' },
      ]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve({
      ...reservation,
      items: [{ ingredient: 'meat', quantity: 3 }],
    });

    // THEN faltan 2
    await expect(attempt).rejects.toMatchObject({ missing: [{ ingredient: 'meat', quantity: 2 }] });
  });

  it('treats an ingredient with no row as fully missing', async () => {
    // GIVEN un ingrediente que la bodega nunca sembró (sin ítem en la cancelación)
    const send = vi.fn().mockRejectedValue(
      canceled([{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve({
      ...reservation,
      items: [{ ingredient: 'meat', quantity: 2 }],
    });

    // THEN falta la cantidad completa
    await expect(attempt).rejects.toMatchObject({ missing: [{ ingredient: 'meat', quantity: 2 }] });
  });

  it('maps a failed reservation Put to ReservationAlreadyExistsError', async () => {
    // GIVEN que el registro de reserva ya existía (reproceso del mismo plato)
    const send = vi.fn().mockRejectedValue(
      canceled([{ Code: 'None' }, { Code: 'None' }, { Code: 'ConditionalCheckFailed' }]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN es un éxito idempotente, no un faltante
    await expect(attempt).rejects.toBeInstanceOf(ReservationAlreadyExistsError);
  });

  it('never leaks a conditional failure as a technical error', async () => {
    // GIVEN una cancelación por stock
    const send = vi.fn().mockRejectedValue(
      canceled([
        { Code: 'ConditionalCheckFailed', Item: { ingredient: { S: 'meat' }, quantity: { N: '0' } } },
        { Code: 'None' },
        { Code: 'None' },
      ]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN el error es de dominio (nota 3: jamás un 500)
    await expect(attempt).rejects.toBeInstanceOf(InsufficientStockError);
  });

  // CARACTERIZACIÓN de un riesgo reportado: bajo contención real DynamoDB cancela con
  // `TransactionConflict` (no con `ConditionalCheckFailed`). El repositorio no sabe traducirlo,
  // así que lo relanza crudo: el consumer libera la clave y deja que SQS reentregue, y cada
  // reentrega suma al `maxReceiveCount: 3` de la DLQ. Este test fija el comportamiento ACTUAL
  // para que cambiarlo sea una decisión consciente. El doble en memoria NO puede reproducirlo.
  it('rethrows a TransactionConflict raw instead of translating it', async () => {
    // GIVEN una cancelación por conflicto de transacciones concurrentes
    const send = vi.fn().mockRejectedValue(
      canceled([{ Code: 'TransactionConflict' }, { Code: 'None' }, { Code: 'None' }]),
    );

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN se propaga la excepción técnica tal cual
    await expect(attempt).rejects.toBeInstanceOf(TransactionCanceledException);
  });

  it('rethrows non transactional failures untouched', async () => {
    // GIVEN un fallo de red
    const send = vi.fn().mockRejectedValue(new Error('socket hang up'));

    // WHEN se reserva
    const attempt = build(send).reserve(reservation);

    // THEN se propaga
    await expect(attempt).rejects.toThrow('socket hang up');
  });
});

describe('DynamoInventoryRepository.restock', () => {
  it('uses an atomic ADD so concurrent restocks add up', async () => {
    // GIVEN un cliente que acepta el update
    const send = vi.fn().mockResolvedValue({});

    // WHEN se reponen 4 unidades
    await build(send).restock('tomato', 4, '2026-01-01T00:00:00.000Z');

    // THEN la expresión es ADD quantity :bought (no SET)
    expect(send.mock.calls[0]?.[0].input.UpdateExpression).toContain('ADD quantity :bought');
  });
});

describe('DynamoInventoryRepository.compensate', () => {
  it('returns nothing and writes nothing when the dish never reserved', async () => {
    // GIVEN que no existe registro de reserva
    const send = vi.fn().mockResolvedValue({});

    // WHEN se compensa
    const returned = await build(send).compensate('ghost', '2026-01-01T00:00:00.000Z');

    // THEN no se devuelve nada y solo hubo una lectura
    expect({ returned, calls: send.mock.calls.length }).toEqual({ returned: [], calls: 1 });
  });

  it('gives the ingredients back with ADD and deletes the reservation in one transaction', async () => {
    // GIVEN una reserva registrada de meat ×1 y cheese ×1
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Item: {
          ingredient: 'RESERVATION#dish-1',
          dishId: 'dish-1',
          orderId: 'order-1',
          items: reservation.items,
          reservedAt: reservation.reservedAt,
        },
      })
      .mockResolvedValueOnce({});

    // WHEN se compensa
    const returned = await build(send).compensate('dish-1', '2026-01-01T00:00:01.000Z');

    // THEN devuelve los ingredientes y la transacción incluye 2 ADD + 1 Delete
    const items = send.mock.calls[1]?.[0].input.TransactItems as Array<Record<string, unknown>>;
    expect({ returned, kinds: items.map((item) => Object.keys(item)[0]) }).toEqual({
      returned: reservation.items,
      kinds: ['Update', 'Update', 'Delete'],
    });
  });

  it('is idempotent when another consumer compensated first', async () => {
    // GIVEN una reserva que desaparece justo antes de borrarla (Delete condicional falla)
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Item: {
          ingredient: 'RESERVATION#dish-1',
          dishId: 'dish-1',
          orderId: 'order-1',
          items: reservation.items,
          reservedAt: reservation.reservedAt,
        },
      })
      .mockRejectedValueOnce(canceled([{ Code: 'None' }, { Code: 'None' }, { Code: 'ConditionalCheckFailed' }]));

    // WHEN se compensa
    const returned = await build(send).compensate('dish-1', '2026-01-01T00:00:01.000Z');

    // THEN no se devuelve nada (el otro consumer ya lo hizo)
    expect(returned).toEqual([]);
  });
});

describe('DynamoInventoryRepository.seed', () => {
  it('creates only the ingredients that did not exist', async () => {
    // GIVEN que 3 de los 10 ya existían (Put condicional falla)
    let call = 0;
    const send = vi.fn().mockImplementation(async () => {
      call += 1;
      if (call <= 3) {
        const error = new Error('exists');
        error.name = 'ConditionalCheckFailedException';
        throw error;
      }
      return {};
    });

    // WHEN se siembra
    const created = await build(send).seed(5, '2026-01-01T00:00:00.000Z');

    // THEN crea los 7 restantes
    expect(created).toBe(7);
  });

  it('propagates a seed failure that is not a conditional check', async () => {
    // GIVEN un fallo de red
    const send = vi.fn().mockRejectedValue(new Error('timeout'));

    // WHEN se siembra
    const attempt = build(send).seed(5, '2026-01-01T00:00:00.000Z');

    // THEN se propaga
    await expect(attempt).rejects.toThrow('timeout');
  });
});
