import { RECIPES } from '@restaurant/contracts';
import { ScriptedRandomSource } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import {
  assertTransition,
  canTransition,
  Dish,
  RESERVABLE_STATUSES,
} from '../src/domain/dish.entity.js';
import { InvalidDishTransitionError, UnknownRecipeError } from '../src/domain/errors.js';
import { DeterministicDishIdFactory } from '../src/infrastructure/recipes/deterministic-dish-id.adapter.js';
import {
  RandomRecipeSelector,
  ScriptedRecipeSelector,
} from '../src/infrastructure/recipes/random-recipe-selector.adapter.js';
import { snapshot } from './support.js';

const NOW = '2026-01-01T00:00:00.000Z';

const burger = RECIPES[0]!;

describe('Dish', () => {
  it('is born with its recipe assigned', () => {
    // GIVEN una receta
    // WHEN se crea el plato
    const dish = Dish.create({ dishId: 'd1', orderId: 'o1', recipe: burger, now: NOW });

    // THEN nace en RECIPE_ASSIGNED
    expect(dish.status).toBe('RECIPE_ASSIGNED');
  });

  it('enters the waiting state when it requests its ingredients', () => {
    // GIVEN un plato con receta asignada
    const dish = Dish.create({ dishId: 'd1', orderId: 'o1', recipe: burger, now: NOW });

    // WHEN pide sus ingredientes
    const waiting = dish.requestIngredients(NOW);

    // THEN pasa a AWAITING_INGREDIENTS
    expect(waiting.status).toBe('AWAITING_INGREDIENTS');
  });

  it('refuses an illegal transition with a domain error', () => {
    // GIVEN un plato ya entregado
    const delivered = Dish.restore(snapshot({ status: 'DELIVERED' }));

    // WHEN intenta volver a pedir ingredientes
    const illegal = (): unknown => delivered.requestIngredients(NOW);

    // THEN la máquina de estados lo rechaza
    expect(illegal).toThrow(InvalidDishTransitionError);
  });

  it('exposes the recipe it was assigned', () => {
    // GIVEN un plato con la hamburguesa
    const dish = Dish.create({ dishId: 'd1', orderId: 'o1', recipe: burger, now: NOW });

    // WHEN se consulta su receta
    const recipe = dish.recipe();

    // THEN es la hamburguesa
    expect(recipe.recipeId).toBe('classic-burger');
  });

  it('fails loudly when the recipe id is not one of the six', () => {
    // GIVEN un plato con una receta inventada
    const dish = Dish.restore(snapshot({ recipeId: 'sushi' }));

    // WHEN se consulta su receta
    const lookup = (): unknown => dish.recipe();

    // THEN se lanza UnknownRecipeError
    expect(lookup).toThrow(UnknownRecipeError);
  });

  it('maps to the API response without internal fields', () => {
    // GIVEN un plato
    const dish = Dish.restore(snapshot());

    // WHEN se convierte a respuesta
    const response = dish.toResponse();

    // THEN no filtra failureReason ni updatedAt
    expect(Object.keys(response).sort()).toEqual(
      ['attempts', 'createdAt', 'deliveredAt', 'dishId', 'orderId', 'recipeId', 'status'].sort(),
    );
  });

  it('exposes ids through accessors', () => {
    // GIVEN un plato
    const dish = Dish.restore(snapshot());

    // WHEN se leen sus ids
    const ids = [dish.dishId, dish.orderId, dish.recipeId];

    // THEN coinciden con el snapshot
    expect(ids).toEqual(['dish-1', 'order-1', 'classic-burger']);
  });
});

describe('dish state machine', () => {
  it('allows a purchasing dish to go back to waiting', () => {
    // GIVEN la tabla de transiciones del contrato
    // WHEN se consulta PURCHASING → AWAITING_INGREDIENTS
    const allowed = canTransition('PURCHASING', 'AWAITING_INGREDIENTS');

    // THEN está permitido (⇄ de la spec)
    expect(allowed).toBe(true);
  });

  it('does not allow leaving DELIVERED', () => {
    // GIVEN un estado terminal
    // WHEN se consulta DELIVERED → PREPARING
    const allowed = canTransition('DELIVERED', 'PREPARING');

    // THEN está prohibido
    expect(allowed).toBe(false);
  });

  it('does not allow skipping straight from waiting to delivered', () => {
    // GIVEN la máquina de estados
    // WHEN se consulta AWAITING_INGREDIENTS → DELIVERED
    const allowed = canTransition('AWAITING_INGREDIENTS', 'DELIVERED');

    // THEN hay que pasar por PREPARING
    expect(allowed).toBe(false);
  });

  it('assertTransition throws for an illegal move', () => {
    // GIVEN FAILED → PREPARING
    // WHEN se afirma
    const illegal = (): void => assertTransition('d1', 'FAILED', 'PREPARING');

    // THEN lanza
    expect(illegal).toThrow(InvalidDishTransitionError);
  });

  it('only waiting and purchasing dishes can still be reserved', () => {
    // GIVEN la constante de estados reservables
    // WHEN se lee
    const statuses = [...RESERVABLE_STATUSES];

    // THEN son exactamente esos dos
    expect(statuses).toEqual(['AWAITING_INGREDIENTS', 'PURCHASING']);
  });
});

describe('RandomRecipeSelector (RN-03)', () => {
  it.each([
    [0, 'classic-burger'],
    [0.2, 'chicken-rice-bowl'],
    [0.5, 'loaded-fries'],
    [0.999, 'meat-cheese-rice'],
  ])('random draw %s selects %s', (draw, expected) => {
    // GIVEN un azar guionizado
    const selector = new RandomRecipeSelector(new ScriptedRandomSource([draw]));

    // WHEN se selecciona una receta
    const recipe = selector.select();

    // THEN la elección es determinista
    expect(recipe.recipeId).toBe(expected);
  });

  it('can reach every one of the six recipes', () => {
    // GIVEN seis sorteos repartidos uniformemente
    const selector = new RandomRecipeSelector(
      new ScriptedRandomSource([0.01, 0.17, 0.34, 0.51, 0.68, 0.85]),
    );

    // WHEN se hacen seis selecciones
    const ids = Array.from({ length: 6 }, () => selector.select().recipeId);

    // THEN salen las seis recetas, ninguna repetida
    expect(new Set(ids).size).toBe(6);
  });

  it('fails when the catalogue is empty', () => {
    // GIVEN un catálogo vacío
    const selector = new RandomRecipeSelector(new ScriptedRandomSource([0.5]), []);

    // WHEN se selecciona
    const pick = (): unknown => selector.select();

    // THEN lanza en vez de devolver undefined
    expect(pick).toThrow();
  });
});

describe('ScriptedRecipeSelector', () => {
  it('cycles through its sequence', () => {
    // GIVEN una secuencia de dos recetas
    const selector = new ScriptedRecipeSelector([RECIPES[0]!, RECIPES[1]!]);

    // WHEN se piden tres
    const ids = [selector.select(), selector.select(), selector.select()].map((r) => r.recipeId);

    // THEN la secuencia se repite
    expect(ids).toEqual(['classic-burger', 'chicken-rice-bowl', 'classic-burger']);
  });

  it('fails on an empty sequence', () => {
    // GIVEN una secuencia vacía
    const selector = new ScriptedRecipeSelector([]);

    // WHEN se selecciona
    const pick = (): unknown => selector.select();

    // THEN lanza
    expect(pick).toThrow();
  });
});

describe('DeterministicDishIdFactory', () => {
  const factory = new DeterministicDishIdFactory();

  it('produces the same id for the same order and index', () => {
    // GIVEN el mismo (orderId, index)
    // WHEN se genera dos veces
    const same = factory.forOrder('o1', 3, NOW) === factory.forOrder('o1', 3, NOW);

    // THEN el id es reproducible
    expect(same).toBe(true);
  });

  it('produces different ids for different indexes of the same order', () => {
    // GIVEN dos platos del mismo pedido
    // WHEN se generan sus ids
    const same = factory.forOrder('o1', 1, NOW) === factory.forOrder('o1', 2, NOW);

    // THEN difieren
    expect(same).toBe(false);
  });

  it('yields a well formed UUID v7', () => {
    // GIVEN un id generado
    const id = factory.forOrder('o1', 0, NOW);

    // WHEN se valida su forma
    const valid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

    // THEN es un UUID v7
    expect(valid).toBe(true);
  });

  it('orders ids by time through the timestamp prefix', () => {
    // GIVEN el mismo pedido en dos instantes
    const early = factory.forOrder('o1', 0, '2026-01-01T00:00:00.000Z');
    const late = factory.forOrder('o1', 0, '2026-01-01T00:00:05.000Z');

    // WHEN se comparan lexicográficamente
    const ordered = early < late;

    // THEN el más tardío ordena después (UUID v7)
    expect(ordered).toBe(true);
  });
});
