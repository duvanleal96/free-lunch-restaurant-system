import type { Ingredient } from '@restaurant/contracts';
import type { Clock, Logger } from '@restaurant/platform';
import type { InventoryRepository } from '../domain/ports/inventory-repository.port.js';

/**
 * Consumer de `IngredientsPurchased` — paso 5 del flujo.
 *
 * `ADD quantity :bought` es incremental y atómico: no hay read-modify-write, así que
 * dos reposiciones simultáneas del mismo ingrediente suman, no se pisan.
 * Los platos en espera lo descubren en su siguiente reintento (ADR-0005).
 */
export class RestockIngredientUseCase {
  public constructor(
    private readonly inventory: InventoryRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(ingredient: Ingredient, quantity: number): Promise<void> {
    if (quantity <= 0) return;
    await this.inventory.restock(ingredient, quantity, this.clock.nowIso());
    this.logger.info('inventory_restocked', { ingredient, quantity });
  }
}
