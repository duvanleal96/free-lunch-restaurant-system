import type {
  DishResponse,
  InventoryItemResponse,
  PurchaseResponse,
} from '@restaurant/contracts';
import { FixedClock } from '@restaurant/platform/testing';
import { describe, expect, it, vi } from 'vitest';
import { GetDashboardUseCase } from '../src/application/get-dashboard.use-case.js';
import {
  assembleDashboard,
  deliveryDurationsMs,
  IN_PROGRESS_DISH_STATUSES,
  percentile95,
} from '../src/domain/dashboard.js';
import { InMemoryOrderRepository, orderSnapshot } from './support.js';

const dish = (overrides: Partial<DishResponse> = {}): DishResponse => ({
  dishId: 'dish-1',
  orderId: 'order-1',
  recipeId: 'classic-burger',
  status: 'PREPARING',
  attempts: 0,
  deliveredAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

const stockOf = (ingredient: 'tomato' | 'meat', quantity: number): InventoryItemResponse => ({
  ingredient,
  quantity,
  updatedAt: '2026-01-01T00:00:00.000Z',
});

const purchase: PurchaseResponse = {
  purchaseId: 'p-1',
  ingredient: 'tomato',
  quantityRequested: 1,
  quantitySold: 4,
  status: 'SUCCESS',
  attempt: 1,
  latencyMs: 420,
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('percentile95', () => {
  it('returns zero for no samples', () => {
    // GIVEN sin muestras
    // WHEN se calcula el p95
    const p95 = percentile95([]);

    // THEN es 0
    expect(p95).toBe(0);
  });

  it('returns the 95th percentile by nearest rank', () => {
    // GIVEN 100 muestras 1..100
    const samples = Array.from({ length: 100 }, (_unused, index) => index + 1);

    // WHEN se calcula el p95
    const p95 = percentile95(samples);

    // THEN es 95
    expect(p95).toBe(95);
  });

  it('does not depend on the input order', () => {
    // GIVEN muestras desordenadas
    // WHEN se calcula el p95
    const p95 = percentile95([30, 10, 20]);

    // THEN toma el valor más alto de las 3 (rango más cercano)
    expect(p95).toBe(30);
  });
});

describe('deliveryDurationsMs', () => {
  it('computes delivery time and drops invalid samples', () => {
    // GIVEN una muestra válida (5 s), una con fecha rota y una con tiempo negativo
    const durations = deliveryDurationsMs([
      { createdAt: '2026-01-01T00:00:00.000Z', deliveredAt: '2026-01-01T00:00:05.000Z' },
      { createdAt: 'basura', deliveredAt: '2026-01-01T00:00:05.000Z' },
      { createdAt: '2026-01-01T00:00:05.000Z', deliveredAt: '2026-01-01T00:00:00.000Z' },
    ]);

    // WHEN se calculan las duraciones
    // THEN solo sobrevive la válida
    expect(durations).toEqual([5000]);
  });
});

describe('assembleDashboard', () => {
  const base = {
    inventory: [stockOf('tomato', 3)],
    dishesInProgress: [dish(), dish({ dishId: 'dish-2' })],
    recentOrders: [
      {
        orderId: 'order-1',
        quantity: 10,
        status: 'IN_PROGRESS' as const,
        deliveredCount: 4,
        failedCount: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    recentPurchases: [purchase],
    deliveredSamples: [
      { createdAt: '2026-01-01T00:00:00.000Z', deliveredAt: '2026-01-01T00:00:02.000Z' },
    ],
    generatedAt: '2026-01-01T00:00:10.000Z',
  };

  it('always includes the six recipes', () => {
    // GIVEN un dashboard vacío
    // WHEN se ensambla
    const dashboard = assembleDashboard({ ...base, recentOrders: [], dishesInProgress: [] });

    // THEN trae las 6 recetas (bloque 5 de CRITERIO-3.1)
    expect(dashboard.recipes).toHaveLength(6);
  });

  it('sums delivered and failed dishes across the recent orders', () => {
    // GIVEN un pedido con 4 entregados y 1 fallido
    // WHEN se ensambla
    const { stats } = assembleDashboard(base);

    // THEN las estadísticas los reflejan
    expect([stats.totalDelivered, stats.totalFailed]).toEqual([4, 1]);
  });

  it('counts the dishes in progress', () => {
    // GIVEN dos platos en curso
    // WHEN se ensambla
    const { stats } = assembleDashboard(base);

    // THEN totalInProgress = 2
    expect(stats.totalInProgress).toBe(2);
  });

  it('derives the p95 delivery time from the delivered sample', () => {
    // GIVEN una muestra de entrega de 2 s
    // WHEN se ensambla
    const { stats } = assembleDashboard(base);

    // THEN p95DeliveryMs = 2000
    expect(stats.p95DeliveryMs).toBe(2000);
  });

  it('stamps the generation time it was given', () => {
    // GIVEN generatedAt conocido
    // WHEN se ensambla
    const dashboard = assembleDashboard(base);

    // THEN se conserva
    expect(dashboard.generatedAt).toBe('2026-01-01T00:00:10.000Z');
  });
});

describe('GetDashboardUseCase', () => {
  const build = async () => {
    const orders = new InMemoryOrderRepository();
    await orders.create(
      orderSnapshot({ orderId: 'old', status: 'COMPLETED', createdAt: '2026-01-01T00:00:00.000Z', deliveredCount: 3 }),
    );
    await orders.create(
      orderSnapshot({ orderId: 'new', status: 'IN_PROGRESS', createdAt: '2026-01-01T00:05:00.000Z', deliveredCount: 2 }),
    );
    const listByStatus = vi.fn().mockResolvedValue([dish()]);
    const useCase = new GetDashboardUseCase(
      orders,
      {
        listByStatus,
        // Recuento REAL, independiente del truncado de la lista (ver dashboard.ts).
        countByStatus: async () => 1,
        listByOrder: async () => [],
        sampleDelivered: async () => [
          { createdAt: '2026-01-01T00:00:00.000Z', deliveredAt: '2026-01-01T00:00:03.000Z' },
        ],
      },
      { list: async () => [stockOf('tomato', 3), stockOf('meat', 5)] },
      { listRecent: async () => [purchase] },
      new FixedClock('2026-01-01T01:00:00.000Z'),
    );
    return { useCase, listByStatus };
  };

  it('returns the five blocks of CRITERIO-3.1', async () => {
    // GIVEN datos en las cuatro fuentes
    const { useCase } = await build();

    // WHEN se pide el dashboard
    const dashboard = await useCase.execute();

    // THEN trae inventario, platos en curso, pedidos, compras y recetas
    expect({
      inventory: dashboard.inventory.length,
      dishes: dashboard.dishesInProgress.length,
      orders: dashboard.recentOrders.length,
      purchases: dashboard.recentPurchases.length,
      recipes: dashboard.recipes.length,
    }).toEqual({ inventory: 2, dishes: 1, orders: 2, purchases: 1, recipes: 6 });
  });

  it('lists the newest order first across all statuses', async () => {
    // GIVEN un pedido COMPLETED antiguo y uno IN_PROGRESS reciente
    const { useCase } = await build();

    // WHEN se pide el dashboard
    const dashboard = await useCase.execute();

    // THEN el reciente va primero aunque su estado se consulte en otro GSI
    expect(dashboard.recentOrders.map((order) => order.orderId)).toEqual(['new', 'old']);
  });

  it('asks for the dishes still in progress, never for delivered or failed ones', async () => {
    // GIVEN el caso de uso
    const { useCase, listByStatus } = await build();

    // WHEN se pide el dashboard
    await useCase.execute();

    // THEN consulta los estados en curso por GSI
    expect(listByStatus).toHaveBeenCalledWith([...IN_PROGRESS_DISH_STATUSES], 60);
  });

  it('uses the injected clock for generatedAt', async () => {
    // GIVEN un reloj fijo
    const { useCase } = await build();

    // WHEN se pide el dashboard
    const dashboard = await useCase.execute();

    // THEN generatedAt es determinista
    expect(dashboard.generatedAt).toBe('2026-01-01T01:00:00.000Z');
  });

  it('reports the p95 delivery time from the sample', async () => {
    // GIVEN una muestra de entrega de 3 s
    const { useCase } = await build();

    // WHEN se pide el dashboard
    const dashboard = await useCase.execute();

    // THEN p95DeliveryMs = 3000
    expect(dashboard.stats.p95DeliveryMs).toBe(3000);
  });
});
