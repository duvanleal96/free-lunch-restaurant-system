import {
  FixedClock,
  InMemoryEventBus,
  InMemoryIdempotencyStore,
  SequentialIdGenerator,
} from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { CreateOrderUseCase } from '../src/application/create-order.use-case.js';
import { OrderInProgressError } from '../src/domain/errors.js';
import { InMemoryOrderRepository, silentLogger } from './support.js';

/**
 * Doble clic SIMULTÁNEO (CRITERIO-1.3).
 *
 * Los tests de idempotencia existentes ejecutan las peticiones en secuencia, así que la
 * segunda siempre encuentra el pedido de la primera ya escrito. Eso deja sin cubrir la
 * condición de carrera real: dos peticiones a la vez, la perdedora reclamando la clave
 * cuando la ganadora aún no ha escrito su pedido.
 *
 * En ese hueco, la perdedora liberaba una clave que NO era suya y creaba su propio
 * pedido: un DUPLICADO, justo bajo la concurrencia que la idempotencia dice proteger.
 */

/** Repositorio que retrasa la escritura: así se abre el hueco de la carrera. */
class SlowWriteOrderRepository extends InMemoryOrderRepository {
  public released = false;
  public override async create(order: Parameters<InMemoryOrderRepository['create']>[0]) {
    await new Promise((resolve) => setImmediate(resolve));
    return super.create(order);
  }
}

const build = () => {
  const orders = new SlowWriteOrderRepository();
  const idempotency = new InMemoryIdempotencyStore();
  const bus = new InMemoryEventBus();
  const useCase = new CreateOrderUseCase(
    orders,
    idempotency,
    bus,
    new FixedClock('2026-01-01T00:00:00.000Z'),
    new SequentialIdGenerator('bbbbbbbb'),
    silentLogger,
  );
  return { orders, idempotency, bus, useCase };
};

describe('doble clic simultáneo (CRITERIO-1.3)', () => {
  it('never creates two orders when both requests share the key', async () => {
    // GIVEN dos peticiones con la MISMA clave, lanzadas a la vez
    const { useCase, orders } = build();

    // WHEN compiten
    const results = await Promise.allSettled([
      useCase.execute({ quantity: 50, idempotencyKey: 'same-key' }),
      useCase.execute({ quantity: 50, idempotencyKey: 'same-key' }),
    ]);

    // THEN existe exactamente UN pedido, pase lo que pase con la perdedora
    expect(orders.orders.size).toBe(1);
  });

  it('answers ORDER_IN_PROGRESS to the loser instead of duplicating', async () => {
    // GIVEN dos peticiones simultáneas con la misma clave
    const { useCase } = build();

    // WHEN compiten
    const results = await Promise.allSettled([
      useCase.execute({ quantity: 10, idempotencyKey: 'same-key' }),
      useCase.execute({ quantity: 10, idempotencyKey: 'same-key' }),
    ]);

    // THEN una gana y la otra recibe un 409 reintentable, nunca un pedido nuevo
    const rejected = results.filter((r) => r.status === 'rejected');
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    expect(fulfilled).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult | undefined)?.reason).toBeInstanceOf(
      OrderInProgressError,
    );
  });

  it('keeps the winner claim intact so a retry is deduplicated, not recreated', async () => {
    // GIVEN una carrera ya resuelta
    const { useCase, orders } = build();
    await Promise.allSettled([
      useCase.execute({ quantity: 10, idempotencyKey: 'same-key' }),
      useCase.execute({ quantity: 10, idempotencyKey: 'same-key' }),
    ]);

    // WHEN el cliente reintenta con la misma clave
    const retry = await useCase.execute({ quantity: 10, idempotencyKey: 'same-key' });

    // THEN recibe el pedido de la ganadora y NO se crea uno nuevo
    expect(retry.created).toBe(false);
    expect(orders.orders.size).toBe(1);
  });
});
