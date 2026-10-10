import {
  RECIPE_BY_ID,
  VALID_DISH_TRANSITIONS,
  type DishResponse,
  type DishStatus,
  type Recipe,
} from '@restaurant/contracts';
import { InvalidDishTransitionError, UnknownRecipeError } from './errors.js';

export interface DishSnapshot {
  readonly dishId: string;
  readonly orderId: string;
  readonly recipeId: string;
  readonly status: DishStatus;
  readonly attempts: number;
  readonly deliveredAt: string | null;
  readonly failureReason: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `true` si la transición está permitida por la máquina de estados del contrato. */
export const canTransition = (from: DishStatus, to: DishStatus): boolean =>
  VALID_DISH_TRANSITIONS[from].includes(to);

export const assertTransition = (dishId: string, from: DishStatus, to: DishStatus): void => {
  if (!canTransition(from, to)) throw new InvalidDishTransitionError(dishId, from, to);
};

/** Estados desde los que un plato todavía puede llegar a `PREPARING`. */
export const RESERVABLE_STATUSES: readonly DishStatus[] = [
  'AWAITING_INGREDIENTS',
  'PURCHASING',
];

export class Dish {
  private constructor(private readonly snapshot: DishSnapshot) {}

  public static create(input: {
    dishId: string;
    orderId: string;
    recipe: Recipe;
    now: string;
  }): Dish {
    return new Dish({
      dishId: input.dishId,
      orderId: input.orderId,
      recipeId: input.recipe.recipeId,
      // El plato nace ya con receta asignada: `PENDING` solo existiría durante
      // los microsegundos entre crear la fila y elegir la receta.
      status: 'RECIPE_ASSIGNED',
      attempts: 0,
      deliveredAt: null,
      failureReason: null,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  public static restore(snapshot: DishSnapshot): Dish {
    return new Dish(snapshot);
  }

  public get dishId(): string {
    return this.snapshot.dishId;
  }

  public get orderId(): string {
    return this.snapshot.orderId;
  }

  public get recipeId(): string {
    return this.snapshot.recipeId;
  }

  public get status(): DishStatus {
    return this.snapshot.status;
  }

  public recipe(): Recipe {
    const recipe = RECIPE_BY_ID.get(this.snapshot.recipeId);
    if (!recipe) throw new UnknownRecipeError(this.snapshot.recipeId);
    return recipe;
  }

  /**
   * `RECIPE_ASSIGNED → AWAITING_INGREDIENTS`. Ocurre en la misma unidad de trabajo que
   * la publicación de `DishCreated`: pedir los ingredientes ES entrar en espera, y
   * hacerlo en memoria evita 500 escrituras extra por pedido.
   */
  public requestIngredients(now: string): Dish {
    assertTransition(this.snapshot.dishId, this.snapshot.status, 'AWAITING_INGREDIENTS');
    return new Dish({ ...this.snapshot, status: 'AWAITING_INGREDIENTS', updatedAt: now });
  }

  public toSnapshot(): DishSnapshot {
    return this.snapshot;
  }

  public toResponse(): DishResponse {
    return {
      dishId: this.snapshot.dishId,
      orderId: this.snapshot.orderId,
      recipeId: this.snapshot.recipeId,
      status: this.snapshot.status,
      attempts: this.snapshot.attempts,
      deliveredAt: this.snapshot.deliveredAt,
      createdAt: this.snapshot.createdAt,
    };
  }
}
