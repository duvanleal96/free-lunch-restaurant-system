import type { Ingredient, MissingIngredient, RecipeIngredient } from '@restaurant/contracts';

export interface InventorySnapshot {
  readonly ingredient: Ingredient;
  readonly quantity: number;
  readonly totalConsumed: number;
  readonly totalPurchased: number;
  readonly updatedAt: string;
}

/** Reserva registrada para un plato: lo que hay que devolver si la saga compensa. */
export interface Reservation {
  readonly dishId: string;
  readonly orderId: string;
  readonly items: readonly RecipeIngredient[];
  readonly reservedAt: string;
}

/** Clave del registro de reserva dentro de la tabla `inventory`. */
export const reservationKey = (dishId: string): string => `RESERVATION#${dishId}`;

export const isReservationKey = (key: string): boolean => key.startsWith('RESERVATION#');

/**
 * RN-07 — solo se compra lo que falta, nunca la cantidad total.
 * Función pura: dada la receta y lo disponible, qué hay que salir a comprar.
 */
export const computeMissing = (
  required: readonly RecipeIngredient[],
  available: ReadonlyMap<string, number>,
): MissingIngredient[] =>
  required.flatMap((item) => {
    const stock = available.get(item.ingredient) ?? 0;
    const shortfall = item.quantity - stock;
    return shortfall > 0
      ? [{ ingredient: item.ingredient, quantity: shortfall, required: item.quantity }]
      : [];
  });

/** Suma cantidades repetidas: una transacción de DynamoDB no admite la misma clave dos veces. */
export const aggregateIngredients = (
  items: readonly RecipeIngredient[],
): RecipeIngredient[] => {
  const totals = new Map<Ingredient, number>();
  for (const item of items) {
    totals.set(item.ingredient, (totals.get(item.ingredient) ?? 0) + item.quantity);
  }
  return [...totals.entries()].map(([ingredient, quantity]) => ({ ingredient, quantity }));
};
