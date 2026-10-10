import { RECIPES } from '@restaurant/contracts';
import { FixedClock, InMemoryEventBus, SequentialIdGenerator } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { CreateDishesUseCase } from '../src/application/create-dishes.use-case.js';
import { DeterministicDishIdFactory } from '../src/infrastructure/recipes/deterministic-dish-id.adapter.js';
import { ScriptedRecipeSelector } from '../src/infrastructure/recipes/random-recipe-selector.adapter.js';
import { InMemoryDishRepository, silentLogger } from './support.js';

const build = (sequence = RECIPES) => {
  const dishes = new InMemoryDishRepository();
  const bus = new InMemoryEventBus();
  const useCase = new CreateDishesUseCase(
    dishes,
    new ScriptedRecipeSelector(sequence),
    new DeterministicDishIdFactory(),
    bus,
    new FixedClock('2026-01-01T00:00:00.000Z'),
    new SequentialIdGenerator('77777777'),
    silentLogger,
  );
  return { dishes, bus, useCase };
};

const input = (quantity: number) => ({
  orderId: 'order-1',
  quantity,
  requestedAt: '2026-01-01T00:00:00.000Z',
  causationId: 'order-placed-event',
});

describe('CreateDishesUseCase', () => {
  it('creates exactly as many dishes as the order requested', async () => {
    // GIVEN un pedido de 50 platos
    const { dishes, useCase } = build();

    // WHEN la cocina procesa OrderPlaced
    await useCase.execute(input(50));

    // THEN existen 50 platos
    expect(dishes.dishes.size).toBe(50);
  });

  it('publishes one DishCreated per dish', async () => {
    // GIVEN un pedido de 50 platos
    const { bus, useCase } = build();

    // WHEN se procesa
    await useCase.execute(input(50));

    // THEN hay 50 eventos DishCreated
    expect(bus.ofType('DishCreated')).toHaveLength(50);
  });

  it('groups every DishCreated by its dishId so the dishes advance in parallel', async () => {
    // GIVEN un pedido de 12 platos
    const { bus, useCase } = build();

    // WHEN se procesa
    await useCase.execute(input(12));

    // THEN cada evento lleva un groupId distinto (el propio dishId)
    expect(new Set(bus.ofType('DishCreated').map((m) => m.groupId)).size).toBe(12);
  });

  it('every dish is born waiting for ingredients', async () => {
    // GIVEN un pedido de 6 platos
    const { dishes, useCase } = build();

    // WHEN se procesa
    await useCase.execute(input(6));

    // THEN todos están en AWAITING_INGREDIENTS (el estado inicial es RECIPE_ASSIGNED → AWAITING)
    expect([...dishes.dishes.values()].map((dish) => dish.status)).toEqual(
      Array.from({ length: 6 }, () => 'AWAITING_INGREDIENTS'),
    );
  });

  it('assigns the recipes the selector picks, in order', async () => {
    // GIVEN un selector guionizado: loaded-fries y luego garden-salad
    const fries = RECIPES.find((recipe) => recipe.recipeId === 'loaded-fries');
    const salad = RECIPES.find((recipe) => recipe.recipeId === 'garden-salad');
    const { dishes, useCase } = build([fries!, salad!]);

    // WHEN se piden 2 platos
    await useCase.execute(input(2));

    // THEN cada plato recibe la receta del guion
    expect([...dishes.dishes.values()].map((dish) => dish.recipeId)).toEqual([
      'loaded-fries',
      'garden-salad',
    ]);
  });

  it('asks the warehouse for exactly the ingredients of the assigned recipe', async () => {
    // GIVEN un selector que siempre devuelve la hamburguesa
    const burger = RECIPES.find((recipe) => recipe.recipeId === 'classic-burger');
    const { bus, useCase } = build([burger!]);

    // WHEN se pide 1 plato
    await useCase.execute(input(1));

    // THEN el DishCreated trae los 5 ingredientes de la receta
    expect((bus.ofType('DishCreated')[0]?.envelope.payload as { ingredients: unknown }).ingredients).toEqual(
      burger?.ingredients,
    );
  });

  it('correlates every event with the order and points to the OrderPlaced that caused it', async () => {
    // GIVEN un pedido
    const { bus, useCase } = build();

    // WHEN se procesa
    await useCase.execute(input(3));

    // THEN todos los sobres comparten correlationId y causationId
    expect(
      bus.ofType('DishCreated').map((m) => [m.envelope.correlationId, m.envelope.causationId]),
    ).toEqual(Array.from({ length: 3 }, () => ['order-1', 'order-placed-event']));
  });

  it('reprocessing the same OrderPlaced rewrites the same dishes instead of duplicating them', async () => {
    // GIVEN un OrderPlaced ya procesado
    const { dishes, useCase } = build();
    await useCase.execute(input(10));

    // WHEN SQS reentrega el evento a medio camino y se reprocesa
    await useCase.execute(input(10));

    // THEN siguen existiendo 10 platos, no 20 (ids deterministas por orderId#index)
    expect(dishes.dishes.size).toBe(10);
  });

  it('returns the snapshots of the dishes it created', async () => {
    // GIVEN un pedido de 4
    const { useCase } = build();

    // WHEN se procesa
    const snapshots = await useCase.execute(input(4));

    // THEN devuelve 4 snapshots
    expect(snapshots).toHaveLength(4);
  });
});
