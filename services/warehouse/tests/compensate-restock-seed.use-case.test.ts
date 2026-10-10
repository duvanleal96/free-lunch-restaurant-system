import { INGREDIENTS } from '@restaurant/contracts';
import { FixedClock } from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { CompensateDishUseCase } from '../src/application/compensate-dish.use-case.js';
import { RestockIngredientUseCase } from '../src/application/restock-ingredient.use-case.js';
import { SeedInventoryUseCase } from '../src/application/seed-inventory.use-case.js';
import { InMemoryInventoryRepository } from '../src/infrastructure/persistence/in-memory-inventory.repository.js';
import { dishCreated, harness, silentLogger } from './support.js';

const burger = [
  { ingredient: 'meat', quantity: 1 },
  { ingredient: 'cheese', quantity: 1 },
] as const;

describe('CompensateDishUseCase', () => {
  it('failed dish compensates by returning ingredients', async () => {
    // GIVEN un plato que reservó meat y cheese de un stock de 5
    const { repo, reserve, clock } = harness({ meat: 5, cheese: 5 });
    await reserve.execute({ dish: dishCreated('dish-1', burger), causationId: 'c', attempt: 1 });
    const compensate = new CompensateDishUseCase(repo, clock, silentLogger);

    // WHEN el plato falla definitivamente y se compensa
    await compensate.execute('dish-1', 'timeout');

    // THEN el stock vuelve exactamente a 5 de cada uno
    expect([repo.quantityOf('meat'), repo.quantityOf('cheese')]).toEqual([5, 5]);
  });

  it('removes the reservation record once compensated', async () => {
    // GIVEN un plato reservado
    const { repo, reserve, clock } = harness({ meat: 5, cheese: 5 });
    await reserve.execute({ dish: dishCreated('dish-1', burger), causationId: 'c', attempt: 1 });
    const compensate = new CompensateDishUseCase(repo, clock, silentLogger);

    // WHEN se compensa
    await compensate.execute('dish-1', 'timeout');

    // THEN ya no queda reserva que devolver
    expect(await repo.findReservation('dish-1')).toBeNull();
  });

  it('compensating twice returns the ingredients only once', async () => {
    // GIVEN un plato reservado y ya compensado
    const { repo, reserve, clock } = harness({ meat: 5, cheese: 5 });
    await reserve.execute({ dish: dishCreated('dish-1', burger), causationId: 'c', attempt: 1 });
    const compensate = new CompensateDishUseCase(repo, clock, silentLogger);
    await compensate.execute('dish-1', 'timeout');

    // WHEN llega un segundo DishFailed del mismo plato
    await compensate.execute('dish-1', 'timeout');

    // THEN el stock no supera el original (RN-13: efecto único)
    expect(repo.quantityOf('meat')).toBe(5);
  });

  it('does nothing for a dish that never reserved anything', async () => {
    // GIVEN un plato fallido que nunca llegó a reservar
    const { repo, clock } = harness({ meat: 5 });
    const compensate = new CompensateDishUseCase(repo, clock, silentLogger);

    // WHEN se compensa
    await compensate.execute('ghost-dish', 'no-stock');

    // THEN el inventario no se inflama
    expect(repo.quantityOf('meat')).toBe(5);
  });

  it('allows the freed ingredients to be reserved by another dish', async () => {
    // GIVEN un plato que acapara el único meat y luego falla
    const { repo, reserve, clock } = harness({ meat: 1 });
    await reserve.execute({
      dish: dishCreated('dish-1', [{ ingredient: 'meat', quantity: 1 }]),
      causationId: 'c',
      attempt: 1,
    });
    await new CompensateDishUseCase(repo, clock, silentLogger).execute('dish-1', 'timeout');

    // WHEN otro plato intenta reservar
    const outcome = await reserve.execute({
      dish: dishCreated('dish-2', [{ ingredient: 'meat', quantity: 1 }]),
      causationId: 'c2',
      attempt: 1,
    });

    // THEN lo consigue
    expect(outcome).toEqual({ kind: 'reserved' });
  });
});

describe('RestockIngredientUseCase', () => {
  it('adds the purchased quantity on top of the current stock', async () => {
    // GIVEN 1 unidad de tomato
    const repo = new InMemoryInventoryRepository({ tomato: 1 });
    const restock = new RestockIngredientUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se reponen 4
    await restock.execute('tomato', 4);

    // THEN el stock es 5 (ADD, no SET)
    expect(repo.quantityOf('tomato')).toBe(5);
  });

  it('two restocks of the same ingredient add up instead of overwriting each other', async () => {
    // GIVEN dos reposiciones del mismo ingrediente
    const repo = new InMemoryInventoryRepository({ tomato: 0 });
    const restock = new RestockIngredientUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se aplican en paralelo
    await Promise.all([restock.execute('tomato', 3), restock.execute('tomato', 4)]);

    // THEN suman
    expect(repo.quantityOf('tomato')).toBe(7);
  });

  it('ignores a non-positive quantity', async () => {
    // GIVEN stock de 2
    const repo = new InMemoryInventoryRepository({ tomato: 2 });
    const restock = new RestockIngredientUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se intenta reponer 0
    await restock.execute('tomato', 0);

    // THEN no cambia
    expect(repo.quantityOf('tomato')).toBe(2);
  });

  it('tracks the cumulative purchased units for metrics', async () => {
    // GIVEN un stock sin compras previas
    const repo = new InMemoryInventoryRepository({ tomato: 0 });
    const restock = new RestockIngredientUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se compran 4 unidades
    await restock.execute('tomato', 4);

    // THEN totalPurchased las acumula
    const [item] = await repo.list();
    expect(item?.totalPurchased).toBe(4);
  });
});

describe('SeedInventoryUseCase', () => {
  it('seeds 5 units of each of the 10 ingredients on an empty warehouse (RN-01)', async () => {
    // GIVEN una bodega vacía
    const repo = new InMemoryInventoryRepository();
    const seed = new SeedInventoryUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se ejecuta la semilla
    await seed.execute();

    // THEN hay 5 de cada ingrediente
    expect(INGREDIENTS.map((ingredient) => repo.quantityOf(ingredient))).toEqual(
      INGREDIENTS.map(() => 5),
    );
  });

  it('reports how many ingredients it created', async () => {
    // GIVEN una bodega vacía
    const seed = new SeedInventoryUseCase(new InMemoryInventoryRepository(), new FixedClock(), silentLogger);

    // WHEN se ejecuta
    const result = await seed.execute();

    // THEN crea los 10
    expect(result).toEqual({ created: 10, total: 10 });
  });

  it('is idempotent: running it again does not reset a journey in progress', async () => {
    // GIVEN una bodega sembrada con un ingrediente ya consumido
    const repo = new InMemoryInventoryRepository({ meat: 2 });
    const seed = new SeedInventoryUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se vuelve a sembrar
    await seed.execute();

    // THEN meat conserva su valor actual (2), no vuelve a 5
    expect(repo.quantityOf('meat')).toBe(2);
  });

  it('only creates the ingredients that were missing', async () => {
    // GIVEN una bodega con 3 ingredientes ya presentes
    const repo = new InMemoryInventoryRepository({ meat: 1, cheese: 1, rice: 1 });
    const seed = new SeedInventoryUseCase(repo, new FixedClock(), silentLogger);

    // WHEN se siembra
    const result = await seed.execute();

    // THEN crea solo los 7 que faltaban
    expect(result.created).toBe(7);
  });
});
