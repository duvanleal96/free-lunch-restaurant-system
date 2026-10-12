import {
  RECIPES,
  type DashboardResponse,
  type DishResponse,
  type InventoryItemResponse,
  type OrderResponse,
  type PurchaseResponse,
} from '@restaurant/contracts';

/** Platos que el gerente debe ver como "en preparación" (HU-03). */
export const IN_PROGRESS_DISH_STATUSES = [
  'PENDING',
  'RECIPE_ASSIGNED',
  'AWAITING_INGREDIENTS',
  'PURCHASING',
  'PREPARING',
] as const;

export interface DeliveredSample {
  readonly createdAt: string;
  readonly deliveredAt: string;
}

/** Percentil 95 por interpolación de rango más cercano. Función pura y testeable. */
export const percentile95 = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1);
  return sorted[Math.max(index, 0)] ?? 0;
};

export const deliveryDurationsMs = (samples: readonly DeliveredSample[]): number[] =>
  samples
    .map((sample) => Date.parse(sample.deliveredAt) - Date.parse(sample.createdAt))
    .filter((duration) => Number.isFinite(duration) && duration >= 0);

export interface DashboardInput {
  readonly inventory: readonly InventoryItemResponse[];
  readonly dishesInProgress: readonly DishResponse[];
  /** Recuento real, independiente del truncado de `dishesInProgress`. */
  readonly inProgressCount?: number;
  readonly recentOrders: readonly OrderResponse[];
  readonly recentPurchases: readonly PurchaseResponse[];
  readonly deliveredSamples: readonly DeliveredSample[];
  readonly generatedAt: string;
}

/**
 * Ensamblado puro de los cinco bloques de HU-03 más las estadísticas.
 * Sin I/O: los repositorios ya trajeron los datos; aquí solo se componen.
 */
export const assembleDashboard = (input: DashboardInput): DashboardResponse => ({
  inventory: [...input.inventory],
  dishesInProgress: [...input.dishesInProgress],
  recentOrders: [...input.recentOrders],
  recentPurchases: [...input.recentPurchases],
  recipes: RECIPES.map((recipe) => ({
    recipeId: recipe.recipeId,
    name: recipe.name,
    ingredients: [...recipe.ingredients],
  })),
  stats: {
    totalDelivered: input.recentOrders.reduce((sum, order) => sum + order.deliveredCount, 0),
    // `dishesInProgress` viene TRUNCADO por los límites del tablero, así que su longitud
    // no es un recuento: con 28 platos en curso mostraba 12 y parecía que el sistema se
    // había atascado. El recuento real llega aparte.
    totalInProgress: input.inProgressCount ?? input.dishesInProgress.length,
    totalFailed: input.recentOrders.reduce((sum, order) => sum + order.failedCount, 0),
    p95DeliveryMs: percentile95(deliveryDurationsMs(input.deliveredSamples)),
  },
  generatedAt: input.generatedAt,
});
