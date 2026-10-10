import {
  EXPECTED_CONSUMPTION_PER_DISH,
  INGREDIENTS,
  type Ingredient,
} from '@restaurant/contracts';

export interface InventoryLevel {
  readonly ingredient: Ingredient;
  readonly quantity: number;
}

/**
 * Resultado del cálculo determinista del cuello de botella.
 * TODAS estas cifras las produce esta función. El LLM jamás las genera (RN-14).
 */
export interface BottleneckAnalysis {
  readonly ingredient: Ingredient;
  readonly criticality: number;
  readonly stock: number;
  readonly expectedDemand: number;
}

/** Decimales con los que se exponen criticidad y demanda esperada. */
const DECIMALS = 4;

function round(value: number): number {
  const factor = 10 ** DECIMALS;
  return Math.round(value * factor) / factor;
}

/**
 * Criticidad de un ingrediente:
 *
 *   demanda_esperada(i) = platos_pendientes × EXPECTED_CONSUMPTION_PER_DISH[i]
 *   criticidad(i)       = stock_actual(i) / demanda_esperada(i)
 *
 * Es una división, no un problema de IA (ADR-0007). El modelo solo la narra.
 */
export function calculateCriticality(stock: number, expectedDemand: number): number {
  if (expectedDemand <= 0) return Number.POSITIVE_INFINITY;
  return stock / expectedDemand;
}

export function expectedDemandFor(ingredient: Ingredient, pendingDishes: number): number {
  return pendingDishes * EXPECTED_CONSUMPTION_PER_DISH[ingredient];
}

/**
 * Devuelve el ingrediente de MENOR criticidad: el que frenará la jornada.
 * Determinista: ante empate gana el primero en el orden canónico de `INGREDIENTS`.
 * Devuelve `null` si no hay platos pendientes (no hay nada que frenar).
 */
export function calculateBottleneck(
  inventory: readonly InventoryLevel[],
  pendingDishes: number,
): BottleneckAnalysis | null {
  if (!Number.isFinite(pendingDishes) || pendingDishes <= 0) return null;

  const stockByIngredient = new Map<Ingredient, number>(
    inventory.map((item) => [item.ingredient, item.quantity]),
  );

  let worst: BottleneckAnalysis | null = null;

  for (const ingredient of INGREDIENTS) {
    const expectedDemand = expectedDemandFor(ingredient, pendingDishes);
    if (expectedDemand <= 0) continue;

    const stock = stockByIngredient.get(ingredient) ?? 0;
    const criticality = calculateCriticality(stock, expectedDemand);

    if (worst === null || criticality < worst.criticality) {
      worst = {
        ingredient,
        criticality: round(criticality),
        stock,
        expectedDemand: round(expectedDemand),
      };
    }
  }

  return worst;
}
