import { EXPECTED_CONSUMPTION_PER_DISH, INGREDIENTS } from '@restaurant/contracts';
import { describe, expect, it } from 'vitest';
import {
  calculateBottleneck,
  calculateCriticality,
  expectedDemandFor,
} from '../src/domain/bottleneck.js';

const fullStock = (quantity: number) => INGREDIENTS.map((ingredient) => ({ ingredient, quantity }));

describe('calculateCriticality', () => {
  it('divides the stock by the expected demand', () => {
    // GIVEN stock 3 y demanda esperada 6
    // WHEN se calcula la criticidad
    const criticality = calculateCriticality(3, 6);

    // THEN es 0,5
    expect(criticality).toBe(0.5);
  });

  it('is infinite when nothing is expected to be consumed', () => {
    // GIVEN demanda cero
    // WHEN se calcula
    const criticality = calculateCriticality(5, 0);

    // THEN no hay riesgo
    expect(criticality).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('expectedDemandFor', () => {
  it('multiplies the pending dishes by the average consumption per dish', () => {
    // GIVEN 10 platos pendientes y tomato presente en 2 de 6 recetas con 1 unidad
    // WHEN se calcula la demanda
    const demand = expectedDemandFor('tomato', 10);

    // THEN es 10 × (2/6)
    expect(demand).toBeCloseTo(10 * EXPECTED_CONSUMPTION_PER_DISH.tomato, 10);
  });
});

describe('calculateBottleneck', () => {
  it('picks the ingredient with the lowest criticality', () => {
    // GIVEN 5 unidades de todo menos 1 de tomato, y 10 platos pendientes
    const inventory = fullStock(5).map((item) =>
      item.ingredient === 'tomato' ? { ...item, quantity: 1 } : item,
    );

    // WHEN se calcula el cuello de botella
    const bottleneck = calculateBottleneck(inventory, 10);

    // THEN es tomato
    expect(bottleneck?.ingredient).toBe('tomato');
  });

  it('computes criticality as stock divided by pending dishes times average consumption', () => {
    // GIVEN tomato con 1 unidad, 10 platos pendientes y demanda media 2/6 por plato
    const inventory = fullStock(5).map((item) =>
      item.ingredient === 'tomato' ? { ...item, quantity: 1 } : item,
    );

    // WHEN se calcula
    const bottleneck = calculateBottleneck(inventory, 10);

    // THEN la criticidad es 1 / (10 × 2/6) = 0,3 y la demanda 3,3333
    expect(bottleneck).toEqual({
      ingredient: 'tomato',
      criticality: 0.3,
      stock: 1,
      expectedDemand: 3.3333,
    });
  });

  it('is deterministic: the same inputs always give the same answer', () => {
    // GIVEN el mismo inventario y demanda
    const inventory = fullStock(2);

    // WHEN se calcula dos veces
    const first = calculateBottleneck(inventory, 12);
    const second = calculateBottleneck(inventory, 12);

    // THEN el resultado es idéntico
    expect(second).toEqual(first);
  });

  it('breaks ties by the canonical ingredient order', () => {
    // GIVEN stock 0 en todos los ingredientes (criticidad 0 empatada)
    const inventory = fullStock(0);

    // WHEN se calcula
    const bottleneck = calculateBottleneck(inventory, 4);

    // THEN gana el primero del orden canónico
    expect(bottleneck?.ingredient).toBe(INGREDIENTS[0]);
  });

  it('treats an ingredient missing from the inventory as zero stock', () => {
    // GIVEN un inventario que solo conoce tomato
    // WHEN se calcula con platos pendientes
    const bottleneck = calculateBottleneck([{ ingredient: 'tomato', quantity: 5 }], 6);

    // THEN algún ingrediente ausente (stock 0) es el cuello de botella
    expect(bottleneck?.stock).toBe(0);
  });

  it('returns null when there are no pending dishes', () => {
    // GIVEN cero platos pendientes
    // WHEN se calcula
    const bottleneck = calculateBottleneck(fullStock(5), 0);

    // THEN no hay nada que frenar
    expect(bottleneck).toBeNull();
  });

  it('returns null for a non finite pending count', () => {
    // GIVEN un conteo corrupto
    // WHEN se calcula
    const bottleneck = calculateBottleneck(fullStock(5), Number.NaN);

    // THEN se descarta
    expect(bottleneck).toBeNull();
  });
});
