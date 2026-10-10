import type { Logger } from '@restaurant/platform';
import type { DishSnapshot } from '../src/domain/dish.entity.js';
import type { DishPatch, DishRepository } from '../src/domain/ports/dish-repository.port.js';
import type { DishStatus } from '@restaurant/contracts';

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

/**
 * Repositorio de platos en memoria con la misma semántica que el de DynamoDB:
 * `createMany` es un `Put` (reescribir las mismas claves no duplica) y `transition`
 * es una escritura condicional sobre el estado actual (devuelve `null` si no cumple).
 */
export class InMemoryDishRepository implements DishRepository {
  public readonly dishes = new Map<string, DishSnapshot>();

  public async createMany(dishes: readonly DishSnapshot[]): Promise<void> {
    for (const dish of dishes) this.dishes.set(dish.dishId, dish);
  }

  public async findById(dishId: string): Promise<DishSnapshot | null> {
    return this.dishes.get(dishId) ?? null;
  }

  public async transition(
    dishId: string,
    from: readonly DishStatus[],
    to: DishStatus,
    patch: DishPatch,
    now: string,
  ): Promise<DishSnapshot | null> {
    const current = this.dishes.get(dishId);
    if (!current || !from.includes(current.status)) return null;
    const next: DishSnapshot = {
      ...current,
      status: to,
      updatedAt: now,
      attempts: current.attempts + (patch.incrementAttempts ? 1 : 0),
      deliveredAt: patch.deliveredAt ?? current.deliveredAt,
      failureReason: patch.failureReason ?? current.failureReason,
    };
    this.dishes.set(dishId, next);
    return next;
  }

  public statusOf(dishId: string): DishStatus | undefined {
    return this.dishes.get(dishId)?.status;
  }
}

export const snapshot = (overrides: Partial<DishSnapshot> = {}): DishSnapshot => ({
  dishId: 'dish-1',
  orderId: 'order-1',
  recipeId: 'classic-burger',
  status: 'AWAITING_INGREDIENTS',
  attempts: 0,
  deliveredAt: null,
  failureReason: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});
