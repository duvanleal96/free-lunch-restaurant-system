import { INGREDIENTS, INITIAL_STOCK_PER_INGREDIENT } from '@restaurant/contracts';
import type { Clock, Logger } from '@restaurant/platform';
import type { InventoryRepository } from '../domain/ports/inventory-repository.port.js';

/**
 * RN-01 — la bodega arranca con 5 unidades de cada uno de los 10 ingredientes.
 *
 * La semilla es idempotente (`attribute_not_exists`): se puede ejecutar en cada
 * despliegue sin reiniciar el inventario de una jornada en curso.
 */
export class SeedInventoryUseCase {
  public constructor(
    private readonly inventory: InventoryRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(
    quantityPerIngredient: number = INITIAL_STOCK_PER_INGREDIENT,
  ): Promise<{ created: number; total: number }> {
    const created = await this.inventory.seed(quantityPerIngredient, this.clock.nowIso());
    this.logger.info('inventory_seeded', { created, total: INGREDIENTS.length });
    return { created, total: INGREDIENTS.length };
  }
}
