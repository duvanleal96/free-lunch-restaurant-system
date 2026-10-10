// Superficie pública para los tests de Fase 3 (sin efectos de arranque).
export * from './domain/errors.js';
export * from './domain/dish.entity.js';
export type * from './domain/ports/dish-repository.port.js';
export type * from './domain/ports/recipe-selector.port.js';
export type * from './domain/ports/dish-id-factory.port.js';
export * from './application/create-dishes.use-case.js';
export * from './application/deliver-dish.use-case.js';
export * from './application/mark-dish-purchasing.use-case.js';
export {
  RandomRecipeSelector,
  ScriptedRecipeSelector,
} from './infrastructure/recipes/random-recipe-selector.adapter.js';
export { DeterministicDishIdFactory } from './infrastructure/recipes/deterministic-dish-id.adapter.js';
