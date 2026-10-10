import {
  INGREDIENTS,
  type DashboardResponse,
  type DishResponse,
  type Ingredient,
  type OrderResponse,
  type PurchaseResponse,
} from '@restaurant/contracts';
import type { Clock } from '../src/domain/ports/clock.port.js';
import type { RestaurantDataReader } from '../src/domain/ports/restaurant-data-reader.port.js';
import type { Logger } from '../src/infrastructure/observability/logger.js';

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

/** Reloj controlable: ningún test depende de la hora real. */
export class TestClock implements Clock {
  private ms: number;

  public constructor(start = '2026-01-01T00:00:00.000Z') {
    this.ms = Date.parse(start);
  }

  public now(): Date {
    return new Date(this.ms);
  }

  public nowIso(): string {
    return new Date(this.ms).toISOString();
  }

  public epochMs(): number {
    return this.ms;
  }

  public advance(ms: number): void {
    this.ms += ms;
  }
}

const AT = '2026-01-01T00:00:00.000Z';

export const dish = (index: number, overrides: Partial<DishResponse> = {}): DishResponse => ({
  dishId: `dish-${index}`,
  orderId: 'order-1',
  recipeId: 'classic-burger',
  status: 'AWAITING_INGREDIENTS',
  attempts: 0,
  deliveredAt: null,
  createdAt: AT,
  ...overrides,
});

export const order = (overrides: Partial<OrderResponse> = {}): OrderResponse => ({
  orderId: 'order-1',
  quantity: 17,
  status: 'IN_PROGRESS',
  deliveredCount: 7,
  failedCount: 0,
  createdAt: AT,
  updatedAt: AT,
  ...overrides,
});

export const purchase = (overrides: Partial<PurchaseResponse> = {}): PurchaseResponse => ({
  purchaseId: 'p-1',
  ingredient: 'tomato',
  quantityRequested: 1,
  quantitySold: 4,
  status: 'SUCCESS',
  attempt: 1,
  latencyMs: 420,
  createdAt: AT,
  ...overrides,
});

/** Dashboard con 10 platos pendientes, 7 entregados y tomato casi agotado. */
export const dashboardFixture = (
  stock: Partial<Record<Ingredient, number>> = {},
  overrides: Partial<DashboardResponse> = {},
): DashboardResponse => ({
  inventory: INGREDIENTS.map((ingredient) => ({
    ingredient,
    quantity: stock[ingredient] ?? (ingredient === 'tomato' ? 1 : 5),
    updatedAt: AT,
  })),
  dishesInProgress: Array.from({ length: 10 }, (_unused, index) => dish(index)),
  recentOrders: [order()],
  recentPurchases: [purchase()],
  recipes: [],
  stats: { totalDelivered: 7, totalInProgress: 10, totalFailed: 0, p95DeliveryMs: 2500 },
  generatedAt: AT,
  ...overrides,
});

export class FakeReader implements RestaurantDataReader {
  public dashboardCalls = 0;

  public constructor(
    private readonly dashboard: DashboardResponse | Error = dashboardFixture(),
    private readonly orders: readonly OrderResponse[] = [order()],
    private readonly purchases: readonly PurchaseResponse[] = [purchase()],
  ) {}

  public async getDashboard(): Promise<DashboardResponse> {
    this.dashboardCalls += 1;
    if (this.dashboard instanceof Error) throw this.dashboard;
    return this.dashboard;
  }

  public async getOrders(limit: number): Promise<readonly OrderResponse[]> {
    return this.orders.slice(0, limit);
  }

  public async getPurchases(ingredient?: Ingredient): Promise<readonly PurchaseResponse[]> {
    return ingredient === undefined
      ? this.purchases
      : this.purchases.filter((p) => p.ingredient === ingredient);
  }
}

export const narration = (extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    summary: 'La jornada avanza con normalidad.',
    recommendations: ['Revisar el tomate.'],
    ...extra,
  });
