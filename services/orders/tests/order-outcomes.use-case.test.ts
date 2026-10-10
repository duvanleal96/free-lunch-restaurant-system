import { FixedClock } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { GetOrderUseCase } from '../src/application/get-order.use-case.js';
import { ListOrdersUseCase, MAX_PAGE_SIZE } from '../src/application/list-orders.use-case.js';
import { RecordDishOutcomeUseCase } from '../src/application/record-dish-outcome.use-case.js';
import { ResetDemoUseCase } from '../src/application/reset-demo.use-case.js';
import { OrderNotFoundError } from '../src/domain/errors.js';
import { deriveOrderStatus, Order } from '../src/domain/order.entity.js';
import { InMemoryOrderRepository, orderSnapshot, silentLogger } from './support.js';

const clock = () => new FixedClock('2026-01-01T00:00:10.000Z');

describe('RecordDishOutcomeUseCase (CRITERIO-2.1)', () => {
  const seeded = async (quantity: number) => {
    const orders = new InMemoryOrderRepository();
    await orders.create(orderSnapshot({ quantity }));
    return { orders, useCase: new RecordDishOutcomeUseCase(orders, clock(), silentLogger) };
  };

  it('increments deliveredCount when a dish is delivered', async () => {
    // GIVEN un pedido de 10 platos
    const { orders, useCase } = await seeded(10);

    // WHEN se entrega un plato
    await useCase.execute('order-1', 'delivered');

    // THEN deliveredCount = 1
    expect(orders.orders.get('order-1')?.deliveredCount).toBe(1);
  });

  it('moves the order to IN_PROGRESS after the first outcome', async () => {
    // GIVEN un pedido de 10 platos
    const { orders, useCase } = await seeded(10);

    // WHEN se entrega el primer plato
    await useCase.execute('order-1', 'delivered');

    // THEN el pedido está IN_PROGRESS
    expect(orders.orders.get('order-1')?.status).toBe('IN_PROGRESS');
  });

  it('50 dishes delivered in parallel produce exactly 50 increments', async () => {
    // GIVEN un pedido de 50 platos
    const { orders, useCase } = await seeded(50);

    // WHEN llegan 50 DishDelivered a la vez
    await Promise.all(Array.from({ length: 50 }, () => useCase.execute('order-1', 'delivered')));

    // THEN el contador es exactamente 50 (ADD atómico, sin pérdidas)
    expect(orders.orders.get('order-1')?.deliveredCount).toBe(50);
  });

  it('completes the order when every dish was delivered', async () => {
    // GIVEN un pedido de 3 platos
    const { orders, useCase } = await seeded(3);

    // WHEN se entregan los 3
    await Promise.all([
      useCase.execute('order-1', 'delivered'),
      useCase.execute('order-1', 'delivered'),
      useCase.execute('order-1', 'delivered'),
    ]);

    // THEN el pedido queda COMPLETED
    expect(orders.orders.get('order-1')?.status).toBe('COMPLETED');
  });

  it('marks the order PARTIALLY_FAILED when some dish failed', async () => {
    // GIVEN un pedido de 2 platos: uno entregado y uno fallido
    const { orders, useCase } = await seeded(2);

    // WHEN se registran ambos resultados
    await useCase.execute('order-1', 'delivered');
    await useCase.execute('order-1', 'failed');

    // THEN el pedido queda PARTIALLY_FAILED
    expect(orders.orders.get('order-1')?.status).toBe('PARTIALLY_FAILED');
  });

  it('counts failures separately from deliveries', async () => {
    // GIVEN un pedido de 2 platos
    const { orders, useCase } = await seeded(2);

    // WHEN un plato falla
    await useCase.execute('order-1', 'failed');

    // THEN failedCount = 1 y deliveredCount = 0
    expect([orders.orders.get('order-1')?.failedCount, orders.orders.get('order-1')?.deliveredCount]).toEqual([
      1, 0,
    ]);
  });

  it('ignores an outcome for an order that does not exist without throwing', async () => {
    // GIVEN un repositorio vacío
    const useCase = new RecordDishOutcomeUseCase(new InMemoryOrderRepository(), clock(), silentLogger);

    // WHEN llega un DishDelivered huérfano
    const attempt = useCase.execute('ghost', 'delivered');

    // THEN se ignora (reintentar no lo arreglaría)
    await expect(attempt).resolves.toBeUndefined();
  });
});

describe('deriveOrderStatus', () => {
  it.each([
    [10, 0, 0, 'PENDING'],
    [10, 3, 0, 'IN_PROGRESS'],
    [10, 0, 2, 'IN_PROGRESS'],
    [10, 10, 0, 'COMPLETED'],
    [10, 8, 2, 'PARTIALLY_FAILED'],
    [10, 0, 10, 'PARTIALLY_FAILED'],
  ])('quantity %i with %i delivered and %i failed is %s', (quantity, delivered, failed, expected) => {
    // GIVEN los contadores de un pedido
    // WHEN se deriva su estado
    const status = deriveOrderStatus(quantity, delivered, failed);

    // THEN depende solo de los contadores
    expect(status).toBe(expected);
  });
});

describe('Order entity', () => {
  it('starts PENDING with zeroed counters', () => {
    // GIVEN una cantidad válida
    // WHEN se crea el pedido
    const order = Order.place({
      orderId: 'o1',
      quantity: 5,
      idempotencyKey: 'k',
      now: '2026-01-01T00:00:00.000Z',
    });

    // THEN nace PENDING con contadores en cero
    expect(order.toResponse()).toMatchObject({ status: 'PENDING', deliveredCount: 0, failedCount: 0 });
  });

  it('does not leak the idempotency key in the API response', () => {
    // GIVEN un pedido
    const order = Order.place({
      orderId: 'o1',
      quantity: 5,
      idempotencyKey: 'secret-key',
      now: '2026-01-01T00:00:00.000Z',
    });

    // WHEN se serializa para la API
    const keys = Object.keys(order.toResponse());

    // THEN idempotencyKey no forma parte de la respuesta
    expect(keys).not.toContain('idempotencyKey');
  });

  it('restores an order from its snapshot', () => {
    // GIVEN un snapshot persistido
    // WHEN se restaura
    const order = Order.restore(orderSnapshot({ status: 'COMPLETED' }));

    // THEN conserva su estado
    expect(order.status).toBe('COMPLETED');
  });
});

describe('GetOrderUseCase', () => {
  it('returns the order together with its dishes', async () => {
    // GIVEN un pedido con un plato
    const orders = new InMemoryOrderRepository();
    await orders.create(orderSnapshot());
    const dish = {
      dishId: 'dish-1',
      orderId: 'order-1',
      recipeId: 'classic-burger',
      status: 'DELIVERED' as const,
      attempts: 1,
      deliveredAt: '2026-01-01T00:00:05.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const useCase = new GetOrderUseCase(orders, {
      listByStatus: async () => [],
      listByOrder: async () => [dish],
      sampleDelivered: async () => [],
    });

    // WHEN se consulta
    const detail = await useCase.execute('order-1');

    // THEN incluye los platos
    expect(detail.dishes).toEqual([dish]);
  });

  it('raises ORDER_NOT_FOUND for an unknown order', async () => {
    // GIVEN un repositorio vacío
    const useCase = new GetOrderUseCase(new InMemoryOrderRepository(), {
      listByStatus: async () => [],
      listByOrder: async () => [],
      sampleDelivered: async () => [],
    });

    // WHEN se consulta un pedido inexistente
    const attempt = useCase.execute('missing');

    // THEN se lanza OrderNotFoundError
    await expect(attempt).rejects.toBeInstanceOf(OrderNotFoundError);
  });
});

describe('ListOrdersUseCase', () => {
  const seededList = async (count: number) => {
    const orders = new InMemoryOrderRepository();
    for (let index = 0; index < count; index += 1) {
      await orders.create(
        orderSnapshot({
          orderId: `order-${index}`,
          createdAt: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
        }),
      );
    }
    return new ListOrdersUseCase(orders);
  };

  it('returns the most recent orders first', async () => {
    // GIVEN tres pedidos creados en distinto momento
    const useCase = await seededList(3);

    // WHEN se lista
    const page = await useCase.execute(10, null);

    // THEN el más reciente va primero
    expect(page.items.map((item) => item.orderId)).toEqual(['order-2', 'order-1', 'order-0']);
  });

  it('caps the page size at the maximum of 50', async () => {
    // GIVEN 60 pedidos
    const useCase = await seededList(60);

    // WHEN se piden 999
    const page = await useCase.execute(999, null);

    // THEN solo devuelve MAX_PAGE_SIZE
    expect(page.items).toHaveLength(MAX_PAGE_SIZE);
  });

  it('never returns an empty page size for a zero or negative limit', async () => {
    // GIVEN 3 pedidos
    const useCase = await seededList(3);

    // WHEN se pide limit 0
    const page = await useCase.execute(0, null);

    // THEN el tamaño mínimo es 1
    expect(page.items).toHaveLength(1);
  });
});

describe('ResetDemoUseCase', () => {
  it('deletes the orders and reseeds the inventory to 5 per ingredient', async () => {
    // GIVEN un pedido existente y un gateway espía
    const orders = new InMemoryOrderRepository();
    await orders.create(orderSnapshot());
    const reseeds: Array<[number, string]> = [];
    const useCase = new ResetDemoUseCase(
      orders,
      { reseedInventory: async (quantity, now) => void reseeds.push([quantity, now]) },
      clock(),
      silentLogger,
    );

    // WHEN se ejecuta el reset
    const result = await useCase.execute();

    // THEN se vació la tabla, se repuso a 5 (RN-01) y se informa la hora
    expect({ orders: orders.orders.size, reseeds, result }).toEqual({
      orders: 0,
      reseeds: [[5, '2026-01-01T00:00:10.000Z']],
      result: { reset: true, resetAt: '2026-01-01T00:00:10.000Z' },
    });
  });
});
