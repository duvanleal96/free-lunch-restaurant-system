import { z } from 'zod';

/** Lista cerrada e inmutable definida por el enunciado del reto. */
export const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
] as const;

export const IngredientSchema = z.enum(INGREDIENTS);
export type Ingredient = z.infer<typeof IngredientSchema>;

/** RN-01: la bodega inicia con 5 unidades de cada ingrediente. */
export const INITIAL_STOCK_PER_INGREDIENT = 5;
