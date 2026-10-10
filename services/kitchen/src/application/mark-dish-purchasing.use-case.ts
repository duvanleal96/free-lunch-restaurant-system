import type { Clock, Logger } from '@restaurant/platform';
import type { DishRepository } from '../domain/ports/dish-repository.port.js';

/**
 * Consumer de `IngredientsShortage` — solo mueve el plato a `PURCHASING` para que el
 * gerente vea "Comprando en la plaza" en el dashboard (HU-03, CRITERIO-3.1).
 *
 * No toma ninguna decisión de negocio: la compra la hace `market`. Si la transición no
 * aplica (el plato ya se entregó, por ejemplo) simplemente no hace nada.
 */
export class MarkDishPurchasingUseCase {
  public constructor(
    private readonly dishes: DishRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(dishId: string): Promise<void> {
    const updated = await this.dishes.transition(
      dishId,
      ['AWAITING_INGREDIENTS'],
      'PURCHASING',
      { incrementAttempts: true },
      this.clock.nowIso(),
    );
    if (!updated) this.logger.debug('dish_purchasing_transition_skipped', { dishId });
  }
}
