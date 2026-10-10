import type { Recipe } from '@restaurant/contracts';

/**
 * RN-03: la receta se asigna de forma aleatoria y uniforme entre las 6.
 *
 * Es un puerto a propósito (ADR-0003): si la cocina llamase a `Math.random()` los tests
 * de Fase 3 no podrían afirmar nada sobre qué ingredientes se piden a la bodega.
 */
export interface RecipeSelector {
  select(): Recipe;
}
