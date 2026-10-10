import { z } from 'zod';
import { IngredientSchema, INGREDIENTS, type Ingredient } from './ingredients.js';

export const RecipeIngredientSchema = z.object({
  ingredient: IngredientSchema,
  quantity: z.number().int().positive(),
});
export type RecipeIngredient = z.infer<typeof RecipeIngredientSchema>;

export const RecipeSchema = z.object({
  recipeId: z.string(),
  name: z.string(),
  ingredients: z.array(RecipeIngredientSchema).min(1), // RN-02: al menos un ingrediente
});
export type Recipe = z.infer<typeof RecipeSchema>;

/** RN-02: exactamente 6 recetas, fijas e inmutables. */
export const RECIPES: readonly Recipe[] = Object.freeze([
  {
    recipeId: 'classic-burger',
    name: 'Classic Burger',
    ingredients: [
      { ingredient: 'meat', quantity: 1 }, { ingredient: 'cheese', quantity: 1 },
      { ingredient: 'lettuce', quantity: 1 }, { ingredient: 'tomato', quantity: 1 },
      { ingredient: 'ketchup', quantity: 1 },
    ],
  },
  {
    recipeId: 'chicken-rice-bowl',
    name: 'Chicken Rice Bowl',
    ingredients: [
      { ingredient: 'chicken', quantity: 1 }, { ingredient: 'rice', quantity: 2 },
      { ingredient: 'onion', quantity: 1 },
    ],
  },
  {
    recipeId: 'garden-salad',
    name: 'Garden Salad',
    ingredients: [
      { ingredient: 'lettuce', quantity: 2 }, { ingredient: 'tomato', quantity: 1 },
      { ingredient: 'lemon', quantity: 1 }, { ingredient: 'onion', quantity: 1 },
    ],
  },
  {
    recipeId: 'loaded-fries',
    name: 'Loaded Fries',
    ingredients: [
      { ingredient: 'potato', quantity: 2 }, { ingredient: 'cheese', quantity: 1 },
      { ingredient: 'ketchup', quantity: 1 },
    ],
  },
  {
    recipeId: 'lemon-chicken',
    name: 'Lemon Chicken',
    ingredients: [
      { ingredient: 'chicken', quantity: 2 }, { ingredient: 'lemon', quantity: 1 },
      { ingredient: 'potato', quantity: 1 },
    ],
  },
  {
    recipeId: 'meat-cheese-rice',
    name: 'Meat & Cheese Rice',
    ingredients: [
      { ingredient: 'meat', quantity: 1 }, { ingredient: 'rice', quantity: 1 },
      { ingredient: 'cheese', quantity: 1 }, { ingredient: 'onion', quantity: 1 },
    ],
  },
]);

export const RECIPE_BY_ID: ReadonlyMap<string, Recipe> =
  new Map(RECIPES.map((r) => [r.recipeId, r]));

/**
 * Consumo esperado de cada ingrediente por plato, asumiendo recetas equiprobables.
 * Base del cálculo DETERMINISTA del cuello de botella (RN-14, ADR-0007):
 * el LLM nunca calcula esto, solo lo narra.
 */
export const EXPECTED_CONSUMPTION_PER_DISH: Readonly<Record<Ingredient, number>> =
  Object.freeze(
    Object.fromEntries(
      INGREDIENTS.map((ing) => [
        ing,
        RECIPES.reduce(
          (sum, r) => sum + (r.ingredients.find((i) => i.ingredient === ing)?.quantity ?? 0),
          0,
        ) / RECIPES.length,
      ]),
    ) as Record<Ingredient, number>,
  );
