import type { DishStatus } from '@restaurant/contracts';
import type { DishSnapshot } from '../dish.entity.js';

export interface DishPatch {
  readonly deliveredAt?: string;
  readonly failureReason?: string;
  readonly incrementAttempts?: boolean;
}

/** Puerto de persistencia del agregado `Dish`. */
export interface DishRepository {
  /** Alta masiva idempotente: `BatchWriteItem` en lotes de 25. */
  createMany(dishes: readonly DishSnapshot[]): Promise<void>;
  findById(dishId: string): Promise<DishSnapshot | null>;
  /**
   * Transición guardada por `ConditionExpression` sobre el estado actual.
   * Devuelve `null` si el plato ya no estaba en ninguno de los estados `from`
   * — es decir, si otro consumer se adelantó. Eso es un éxito idempotente, no un error.
   */
  transition(
    dishId: string,
    from: readonly DishStatus[],
    to: DishStatus,
    patch: DishPatch,
    now: string,
  ): Promise<DishSnapshot | null>;
}
