import type { DashboardResponse, DishStatus, Ingredient } from '@restaurant/contracts';
import { DishStatusSchema } from '@restaurant/contracts';
import type { InventoryLevel } from './bottleneck.js';

/**
 * Métricas deterministas de la jornada, derivadas EXCLUSIVAMENTE del payload de
 * `GET /api/v1/dashboard`. Si una cifra no está aquí, el modelo no la conoce:
 * así es imposible que el briefing contradiga al dashboard (CRITERIO-4.1).
 */
export interface JourneyMetrics {
  readonly totalDelivered: number;
  readonly totalInProgress: number;
  readonly totalFailed: number;
  readonly pendingDishes: number;
  readonly p95DeliveryMs: number;
  readonly dishesByStatus: Readonly<Record<DishStatus, number>>;
  readonly inventory: readonly InventoryLevel[];
  readonly depletedIngredients: readonly Ingredient[];
  readonly scarceIngredients: readonly Ingredient[];
  readonly purchases: {
    readonly total: number;
    readonly successful: number;
    readonly notAvailable: number;
    readonly upstreamErrors: number;
    readonly unitsBought: number;
  };
  readonly orders: {
    readonly recentCount: number;
    readonly dishesRequested: number;
    readonly active: number;
    readonly completed: number;
  };
  readonly generatedAt: string;
}

/** Stock por debajo del cual se considera escaso para efectos narrativos. */
const SCARCE_THRESHOLD = 2;

function emptyStatusCounters(): Record<DishStatus, number> {
  const counters = {} as Record<DishStatus, number>;
  for (const status of DishStatusSchema.options) counters[status] = 0;
  return counters;
}

export function buildJourneyMetrics(dashboard: DashboardResponse): JourneyMetrics {
  const dishesByStatus = emptyStatusCounters();
  for (const dish of dashboard.dishesInProgress) {
    dishesByStatus[dish.status] += 1;
  }
  dishesByStatus.DELIVERED = dashboard.stats.totalDelivered;
  dishesByStatus.FAILED = dashboard.stats.totalFailed;

  const inventory: InventoryLevel[] = dashboard.inventory.map((item) => ({
    ingredient: item.ingredient,
    quantity: item.quantity,
  }));

  return {
    totalDelivered: dashboard.stats.totalDelivered,
    totalInProgress: dashboard.stats.totalInProgress,
    totalFailed: dashboard.stats.totalFailed,
    // Platos pendientes = los que aún consumirán ingredientes. Misma cifra que el dashboard.
    pendingDishes: dashboard.stats.totalInProgress,
    p95DeliveryMs: dashboard.stats.p95DeliveryMs,
    dishesByStatus,
    inventory,
    depletedIngredients: inventory.filter((i) => i.quantity === 0).map((i) => i.ingredient),
    scarceIngredients: inventory
      .filter((i) => i.quantity > 0 && i.quantity <= SCARCE_THRESHOLD)
      .map((i) => i.ingredient),
    purchases: summarizePurchases(dashboard),
    orders: summarizeOrders(dashboard),
    generatedAt: dashboard.generatedAt,
  };
}

function summarizePurchases(dashboard: DashboardResponse): JourneyMetrics['purchases'] {
  const purchases = dashboard.recentPurchases;
  return {
    total: purchases.length,
    successful: purchases.filter((p) => p.status === 'SUCCESS').length,
    notAvailable: purchases.filter((p) => p.status === 'NOT_AVAILABLE').length,
    upstreamErrors: purchases.filter((p) => p.status === 'UPSTREAM_ERROR').length,
    unitsBought: purchases.reduce((sum, p) => sum + p.quantitySold, 0),
  };
}

function summarizeOrders(dashboard: DashboardResponse): JourneyMetrics['orders'] {
  const orders = dashboard.recentOrders;
  return {
    recentCount: orders.length,
    dishesRequested: orders.reduce((sum, o) => sum + o.quantity, 0),
    active: orders.filter((o) => o.status === 'PENDING' || o.status === 'IN_PROGRESS').length,
    completed: orders.filter((o) => o.status === 'COMPLETED' || o.status === 'PARTIALLY_FAILED')
      .length,
  };
}
