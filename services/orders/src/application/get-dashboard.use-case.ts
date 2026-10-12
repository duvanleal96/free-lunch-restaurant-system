import { ORDER_STATUS_LABEL_ES, type DashboardResponse } from '@restaurant/contracts';
import type { Clock } from '@restaurant/platform';
import { assembleDashboard, IN_PROGRESS_DISH_STATUSES } from '../domain/dashboard.js';
import { Order } from '../domain/order.entity.js';
import type { OrderRepository } from '../domain/ports/order-repository.port.js';
import type {
  DishRepository,
  InventoryRepository,
  PurchaseRepository,
} from '../domain/ports/read-models.port.js';

const ORDER_STATUSES = Object.keys(ORDER_STATUS_LABEL_ES) as Array<
  keyof typeof ORDER_STATUS_LABEL_ES
>;

export interface DashboardLimits {
  readonly dishesInProgress: number;
  readonly recentOrders: number;
  readonly recentPurchases: number;
  readonly deliveredSample: number;
}

export const DEFAULT_DASHBOARD_LIMITS: DashboardLimits = Object.freeze({
  dishesInProgress: 60,
  recentOrders: 20,
  recentPurchases: 25,
  deliveredSample: 200,
});

/**
 * HU-03 — los cinco bloques en una sola respuesta.
 *
 * Todas las lecturas van por GSI o por clave conocida: ni un solo `Scan`
 * (`.claude/rules/database.md`). Se lanzan en paralelo porque son independientes:
 * el dashboard debe responder rápido aunque consulte cuatro tablas.
 */
export class GetDashboardUseCase {
  public constructor(
    private readonly orders: OrderRepository,
    private readonly dishes: DishRepository,
    private readonly inventory: InventoryRepository,
    private readonly purchases: PurchaseRepository,
    private readonly clock: Clock,
    private readonly limits: DashboardLimits = DEFAULT_DASHBOARD_LIMITS,
  ) {}

  public async execute(): Promise<DashboardResponse> {
    const [inventory, dishesInProgress, inProgressCount, orderPages, recentPurchases, deliveredSamples] =
      await Promise.all([
        this.inventory.list(),
        this.dishes.listByStatus([...IN_PROGRESS_DISH_STATUSES], this.limits.dishesInProgress),
        this.dishes.countByStatus([...IN_PROGRESS_DISH_STATUSES]),
        Promise.all(
          ORDER_STATUSES.map((status) =>
            this.orders.listByStatus(status, this.limits.recentOrders),
          ),
        ),
        this.purchases.listRecent(this.limits.recentPurchases),
        this.dishes.sampleDelivered(this.limits.deliveredSample),
      ]);

    const recentOrders = orderPages
      .flat()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, this.limits.recentOrders)
      .map((snapshot) => Order.restore(snapshot).toResponse());

    return assembleDashboard({
      inventory,
      dishesInProgress,
      inProgressCount,
      recentOrders,
      recentPurchases,
      deliveredSamples,
      generatedAt: this.clock.nowIso(),
    });
  }
}
