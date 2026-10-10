import { DomainError } from '@restaurant/platform';
import type { DishStatus } from '@restaurant/contracts';

/** La máquina de estados del plato es la única fuente de verdad (CLAUDE.md §Dominio). */
export class InvalidDishTransitionError extends DomainError {
  public readonly code = 'INVALID_DISH_TRANSITION';

  public constructor(dishId: string, from: DishStatus, to: DishStatus) {
    super(`El plato ${dishId} no puede pasar de ${from} a ${to}`, { dishId, from, to });
  }
}

export class UnknownRecipeError extends DomainError {
  public readonly code = 'UNKNOWN_RECIPE';

  public constructor(recipeId: string) {
    super(`La receta ${recipeId} no existe`, { recipeId });
  }
}

export class DishNotFoundError extends DomainError {
  public readonly code = 'DISH_NOT_FOUND';

  public constructor(dishId: string) {
    super(`No existe el plato ${dishId}`, { dishId });
  }
}
