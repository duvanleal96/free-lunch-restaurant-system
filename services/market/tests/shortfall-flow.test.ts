import type { Ingredient, IngredientsShortage } from '@restaurant/contracts';
import { FixedClock, InMemoryEventBus, SequentialIdGenerator } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { ReserveIngredientsUseCase } from '../../warehouse/src/application/reserve-ingredients.use-case.js';
import { InMemoryInventoryRepository } from '../../warehouse/src/infrastructure/persistence/in-memory-inventory.repository.js';
import { PurchaseShortfallUseCase } from '../src/application/purchase-shortfall.use-case.js';
import { fakeMarket, InMemoryPurchaseRepository, silentLogger } from './support.js';

/**
 * Costura warehouse → market con el MISMO stock compartido: el `IngredientsShortage` que
 * publica la bodega es exactamente el que consume el market, y el market relee el stock
 * real de esa bodega. Aquí es donde se prueba CRITERIO-2.2 de punta a punta.
 */
const wire = (stock: Partial<Record<Ingredient, number>>) => {
  const clock = new FixedClock('2026-01-01T00:00:00.000Z');
  const warehouse = new InMemoryInventoryRepository(stock);
  const warehouseBus = new InMemoryEventBus();
  const marketBus = new InMemoryEventBus();
  const gateway = fakeMarket([{ kind: 'sell', quantity: 4 }]);
  const purchases = new InMemoryPurchaseRepository();
  const reserve = new ReserveIngredientsUseCase(
    warehouse,
    warehouseBus,
    clock,
    new SequentialIdGenerator('55555555'),
    silentLogger,
  );
  const market = new PurchaseShortfallUseCase(
    gateway,
    purchases,
    { quantityOf: async (ingredient) => warehouse.quantityOf(ingredient) },
    marketBus,
    clock,
    new SequentialIdGenerator('66666666'),
    silentLogger,
  );

  /** Lo que hace el consumer del market con cada IngredientsShortage que recibe. */
  const deliverShortages = async (attempt: number) => {
    const outcomes = [];
    for (const message of warehouseBus.ofType('IngredientsShortage')) {
      const payload = message.envelope.payload as IngredientsShortage;
      for (const missing of payload.missing) {
        outcomes.push(
          await market.execute({
            dishId: payload.dishId,
            orderId: payload.orderId,
            ingredient: missing.ingredient,
            needed: missing.required,
            attempt,
            causationId: message.envelope.eventId,
          }),
        );
      }
    }
    return outcomes;
  };

  return { warehouse, warehouseBus, marketBus, gateway, purchases, reserve, deliverShortages };
};

const doubleTomato = {
  dishId: 'dish-1',
  orderId: 'order-1',
  recipeId: 'garden-salad',
  ingredients: [{ ingredient: 'tomato' as const, quantity: 2 }],
};

describe('shortage flow between warehouse and market (CRITERIO-2.2)', () => {
  // Regresión de BUG-1: con stock parcial (1) y receta de 2, el market debe comprar, porque
  // la decisión "ya cubierto" usa el total requerido (`required`), no solo el faltante.
  it('missing ingredients trigger purchase of only the shortfall', async () => {
    // GIVEN la bodega con 1 unidad de tomato y un plato cuya receta requiere 2 (CRITERIO-2.2)
    const { reserve, deliverShortages, gateway, purchases } = wire({ tomato: 1 });
    await reserve.execute({ dish: doubleTomato, causationId: 'dish-created', attempt: 1 });

    // WHEN el market procesa el IngredientsShortage que publicó la bodega
    await deliverShortages(1);

    // THEN compra tomato una vez y solo pide la unidad que faltaba
    expect({
      calls: gateway.calls,
      requested: purchases.records.map((purchase) => purchase.quantityRequested),
    }).toEqual({ calls: ['tomato'], requested: [1] });
  });

  it('the dish is delivered after the market restocks the shortfall', async () => {
    // GIVEN el mismo faltante ya comprado y repuesto en la bodega
    const { reserve, deliverShortages, marketBus, warehouse } = wire({ tomato: 1 });
    await reserve.execute({ dish: doubleTomato, causationId: 'dish-created', attempt: 1 });
    await deliverShortages(1);
    for (const message of marketBus.ofType('IngredientsPurchased')) {
      const payload = message.envelope.payload as { ingredient: Ingredient; quantity: number };
      await warehouse.restock(payload.ingredient, payload.quantity, '2026-01-01T00:00:01.000Z');
    }

    // WHEN el plato reintenta la reserva
    const outcome = await reserve.execute({
      dish: doubleTomato,
      causationId: 'dish-created-retry',
      attempt: 2,
    });

    // THEN la reserva ya tiene éxito
    expect(outcome).toEqual({ kind: 'reserved' });
  });

  it('buys the full quantity when the warehouse has none of the ingredient', async () => {
    // GIVEN la bodega sin tomato y una receta que requiere 2
    const { reserve, deliverShortages, purchases } = wire({ tomato: 0 });
    await reserve.execute({ dish: doubleTomato, causationId: 'dish-created', attempt: 1 });

    // WHEN el market procesa el faltante
    await deliverShortages(1);

    // THEN el faltante es la cantidad completa (2)
    expect(purchases.records.map((purchase) => purchase.quantityRequested)).toEqual([2]);
  });
});
