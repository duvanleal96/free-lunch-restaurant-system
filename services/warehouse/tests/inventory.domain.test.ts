import { describe, expect, it } from 'vitest';
import { InsufficientStockError } from '../src/domain/errors.js';
import {
  aggregateIngredients,
  computeMissing,
  isReservationKey,
  reservationKey,
} from '../src/domain/inventory.js';

describe('computeMissing (RN-07)', () => {
  it('returns only the shortfall of each ingredient', () => {
    // GIVEN 1 tomato disponible y 2 requeridos
    const available = new Map([['tomato', 1]]);

    // WHEN se calcula lo que falta
    const missing = computeMissing([{ ingredient: 'tomato', quantity: 2 }], available);

    // THEN falta exactamente 1
    expect(missing).toEqual([{ ingredient: 'tomato', quantity: 1, required: 2 }]);
  });

  it('returns nothing when the stock covers the recipe', () => {
    // GIVEN stock suficiente
    const available = new Map([['tomato', 5]]);

    // WHEN se calcula
    const missing = computeMissing([{ ingredient: 'tomato', quantity: 2 }], available);

    // THEN no falta nada
    expect(missing).toEqual([]);
  });

  it('treats an ingredient absent from the warehouse as zero stock', () => {
    // GIVEN un ingrediente que la bodega no conoce
    // WHEN se calcula
    const missing = computeMissing([{ ingredient: 'meat', quantity: 3 }], new Map());

    // THEN falta la cantidad completa
    expect(missing).toEqual([{ ingredient: 'meat', quantity: 3, required: 3 }]);
  });

  it('exact stock is enough', () => {
    // GIVEN stock exactamente igual al requerido
    const available = new Map([['rice', 2]]);

    // WHEN se calcula
    const missing = computeMissing([{ ingredient: 'rice', quantity: 2 }], available);

    // THEN no falta nada (la condición es quantity >= needed)
    expect(missing).toEqual([]);
  });
});

describe('aggregateIngredients', () => {
  it('sums repeated ingredients so a transaction never touches the same key twice', () => {
    // GIVEN lettuce repetida
    const items = [
      { ingredient: 'lettuce', quantity: 1 },
      { ingredient: 'tomato', quantity: 1 },
      { ingredient: 'lettuce', quantity: 1 },
    ] as const;

    // WHEN se agregan
    const aggregated = aggregateIngredients(items);

    // THEN lettuce suma 2 y conserva el orden de aparición
    expect(aggregated).toEqual([
      { ingredient: 'lettuce', quantity: 2 },
      { ingredient: 'tomato', quantity: 1 },
    ]);
  });
});

describe('reservation keys', () => {
  it('namespaces reservations inside the inventory table', () => {
    // GIVEN un plato
    // WHEN se construye su clave
    const key = reservationKey('dish-1');

    // THEN lleva el prefijo RESERVATION#
    expect(key).toBe('RESERVATION#dish-1');
  });

  it('tells reservation records apart from ingredient rows', () => {
    // GIVEN una clave de reserva y una de ingrediente
    // WHEN se clasifican
    const result = [isReservationKey('RESERVATION#dish-1'), isReservationKey('tomato')];

    // THEN solo la primera es una reserva
    expect(result).toEqual([true, false]);
  });
});

describe('InsufficientStockError', () => {
  it('is a business error with a stable code and a readable message', () => {
    // GIVEN un faltante de tomato ×1
    const error = new InsufficientStockError('dish-1', [{ ingredient: 'tomato', quantity: 1 }]);

    // WHEN se inspecciona
    const summary = { code: error.code, message: error.message };

    // THEN expone INSUFFICIENT_STOCK y lista el faltante
    expect(summary).toEqual({
      code: 'INSUFFICIENT_STOCK',
      message: 'Faltan ingredientes para el plato dish-1: tomato ×1',
    });
  });
});
