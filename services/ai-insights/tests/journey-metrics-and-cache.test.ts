import { describe, expect, it } from 'vitest';
import { buildJourneyMetrics } from '../src/domain/journey-metrics.js';
import { InMemoryTtlCache } from '../src/infrastructure/cache/in-memory-ttl-cache.adapter.js';
import {
  dashboardFixture,
  dish,
  order,
  purchase,
  TestClock,
} from './support.js';

describe('buildJourneyMetrics (CRITERIO-4.1)', () => {
  it('copies the headline figures straight from the dashboard stats', () => {
    // GIVEN un dashboard con 7 entregados, 10 en curso y p95 de 2500 ms
    const dashboard = dashboardFixture();

    // WHEN se construyen las métricas
    const metrics = buildJourneyMetrics(dashboard);

    // THEN coinciden con las del dashboard
    expect([metrics.totalDelivered, metrics.totalInProgress, metrics.p95DeliveryMs]).toEqual([7, 10, 2500]);
  });

  it('uses the in-progress count as the number of pending dishes', () => {
    // GIVEN un dashboard con 10 platos en curso
    // WHEN se construyen las métricas
    const metrics = buildJourneyMetrics(dashboardFixture());

    // THEN pendingDishes = 10 (misma cifra que el dashboard)
    expect(metrics.pendingDishes).toBe(10);
  });

  it('flags depleted and scarce ingredients', () => {
    // GIVEN meat en 0, rice en 2 y lemon en 3
    const dashboard = dashboardFixture({ meat: 0, rice: 2, lemon: 3 });

    // WHEN se construyen las métricas
    const metrics = buildJourneyMetrics(dashboard);

    // THEN meat está agotado; tomato (1) y rice (2) son escasos; lemon (3) no
    expect({ depleted: metrics.depletedIngredients, scarce: metrics.scarceIngredients }).toEqual({
      depleted: ['meat'],
      scarce: ['tomato', 'rice'],
    });
  });

  it('counts the in-progress dishes by status and takes delivered/failed from the stats', () => {
    // GIVEN 2 comprando, 1 preparando, 9 entregados, 1 fallido
    const dashboard = dashboardFixture(
      {},
      {
        dishesInProgress: [
          dish(1, { status: 'PURCHASING' }),
          dish(2, { status: 'PURCHASING' }),
          dish(3, { status: 'PREPARING' }),
        ],
        stats: { totalDelivered: 9, totalInProgress: 3, totalFailed: 1, p95DeliveryMs: 0 },
      },
    );

    // WHEN se construyen las métricas
    const { dishesByStatus } = buildJourneyMetrics(dashboard);

    // THEN los contadores combinan ambas fuentes
    expect([
      dishesByStatus.PURCHASING,
      dishesByStatus.PREPARING,
      dishesByStatus.DELIVERED,
      dishesByStatus.FAILED,
    ]).toEqual([2, 1, 9, 1]);
  });

  it('summarises the market purchases by outcome', () => {
    // GIVEN una compra exitosa (4 u.), una sin existencias y un error
    const dashboard = dashboardFixture(
      {},
      {
        recentPurchases: [
          purchase({ status: 'SUCCESS', quantitySold: 4 }),
          purchase({ purchaseId: '2', status: 'NOT_AVAILABLE', quantitySold: 0 }),
          purchase({ purchaseId: '3', status: 'UPSTREAM_ERROR', quantitySold: 0 }),
        ],
      },
    );

    // WHEN se construyen las métricas
    const { purchases } = buildJourneyMetrics(dashboard);

    // THEN el resumen cuadra
    expect(purchases).toEqual({
      total: 3,
      successful: 1,
      notAvailable: 1,
      upstreamErrors: 1,
      unitsBought: 4,
    });
  });

  it('summarises the recent orders as active or completed', () => {
    // GIVEN un pedido en curso, uno completado y uno parcialmente fallido
    const dashboard = dashboardFixture(
      {},
      {
        recentOrders: [
          order({ orderId: 'a', quantity: 10, status: 'IN_PROGRESS' }),
          order({ orderId: 'b', quantity: 5, status: 'COMPLETED' }),
          order({ orderId: 'c', quantity: 3, status: 'PARTIALLY_FAILED' }),
        ],
      },
    );

    // WHEN se construyen las métricas
    const { orders } = buildJourneyMetrics(dashboard);

    // THEN el resumen cuadra
    expect(orders).toEqual({ recentCount: 3, dishesRequested: 18, active: 1, completed: 2 });
  });
});

describe('InMemoryTtlCache', () => {
  it('returns a stored value before it expires', () => {
    // GIVEN un valor con TTL de 60 s
    const clock = new TestClock();
    const cache = new InMemoryTtlCache<string>(clock);
    cache.set('k', 'v', 60_000);

    // WHEN se lee 59,999 s después
    clock.advance(59_999);

    // THEN sigue disponible
    expect(cache.get('k')).toBe('v');
  });

  it('forgets a value once its TTL elapses', () => {
    // GIVEN un valor con TTL de 60 s
    const clock = new TestClock();
    const cache = new InMemoryTtlCache<string>(clock);
    cache.set('k', 'v', 60_000);

    // WHEN se lee a los 60 s exactos
    clock.advance(60_000);

    // THEN expiró
    expect(cache.get('k')).toBeUndefined();
  });

  it('does not store anything with a non positive TTL', () => {
    // GIVEN un TTL de 0
    const cache = new InMemoryTtlCache<string>(new TestClock());
    cache.set('k', 'v', 0);

    // WHEN se lee
    const value = cache.get('k');

    // THEN no se guardó
    expect(value).toBeUndefined();
  });

  it('clear drops every entry', () => {
    // GIVEN dos valores guardados
    const cache = new InMemoryTtlCache<string>(new TestClock());
    cache.set('a', '1', 1000);
    cache.set('b', '2', 1000);

    // WHEN se limpia
    cache.clear();

    // THEN no queda ninguno
    expect([cache.get('a'), cache.get('b')]).toEqual([undefined, undefined]);
  });
});
