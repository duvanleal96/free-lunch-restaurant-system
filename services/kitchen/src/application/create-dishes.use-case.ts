import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type Logger,
  type OutboundEvent,
} from '@restaurant/platform';
import { Dish, type DishSnapshot } from '../domain/dish.entity.js';
import type { DishIdFactory } from '../domain/ports/dish-id-factory.port.js';
import type { DishRepository } from '../domain/ports/dish-repository.port.js';
import type { RecipeSelector } from '../domain/ports/recipe-selector.port.js';

export interface CreateDishesInput {
  readonly orderId: string;
  readonly quantity: number;
  readonly requestedAt: string;
  readonly causationId: string;
}

/**
 * Consumer de `OrderPlaced` — HU-02, paso 2 del flujo.
 *
 * Crea los N platos con receta aleatoria (RN-03) y publica un `DishCreated` por plato
 * con `MessageGroupId = dishId`: así los N platos avanzan en paralelo (ADR-0002), que es
 * exactamente lo contrario de lo que queremos en la cola de compras.
 */
export class CreateDishesUseCase {
  public constructor(
    private readonly dishes: DishRepository,
    private readonly recipes: RecipeSelector,
    private readonly dishIds: DishIdFactory,
    private readonly bus: EventBus,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  public async execute(input: CreateDishesInput): Promise<readonly DishSnapshot[]> {
    const now = this.clock.nowIso();
    const created = Array.from({ length: input.quantity }, (_unused, index) =>
      Dish.create({
        dishId: this.dishIds.forOrder(input.orderId, index, input.requestedAt),
        orderId: input.orderId,
        recipe: this.recipes.select(),
        now,
      }),
    );

    const snapshots = created.map((dish) => dish.requestIngredients(now).toSnapshot());
    await this.dishes.createMany(snapshots);

    const messages: OutboundEvent[] = created.map((dish) => ({
      envelope: createEvent(
        'DishCreated',
        {
          dishId: dish.dishId,
          orderId: dish.orderId,
          recipeId: dish.recipeId,
          ingredients: dish.recipe().ingredients,
        },
        { correlationId: input.orderId, causationId: input.causationId },
        { clock: this.clock, ids: this.ids },
      ),
      groupId: dish.dishId,
    }));

    await this.bus.publishAll(messages);
    this.logger.info('dishes_created', { orderId: input.orderId, quantity: input.quantity });
    return snapshots;
  }
}
