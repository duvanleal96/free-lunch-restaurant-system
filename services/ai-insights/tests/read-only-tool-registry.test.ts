import { describe, expect, it } from 'vitest';
import { ReadOnlyToolRegistry } from '../src/application/tools/read-only-tool-registry.js';
import { UnknownToolError } from '../src/domain/errors.js';
import {
  isReadOnlyToolName,
  READ_ONLY_TOOL_NAMES,
  READ_ONLY_TOOLS,
} from '../src/domain/tool-catalog.js';
import {
  dashboardFixture,
  dish,
  FakeReader,
  order,
  purchase,
} from './support.js';

const registry = (reader = new FakeReader()) => new ReadOnlyToolRegistry(reader);

describe('tool catalogue', () => {
  it('contains exactly the five read-only tools of the spec', () => {
    // GIVEN el catálogo cerrado
    // WHEN se listan sus nombres
    const names = READ_ONLY_TOOLS.map((tool) => tool.name);

    // THEN son los 5 de la spec
    expect(names).toEqual(['getInventory', 'getOrdersSummary', 'getPurchaseHistory', 'getRecipes', 'getDishStatus']);
  });

  it('recognises only catalogue names', () => {
    // GIVEN un nombre válido y uno inventado
    // WHEN se clasifican
    const result = [isReadOnlyToolName('getRecipes'), isReadOnlyToolName('dropTable')];

    // THEN solo el primero pertenece al catálogo
    expect(result).toEqual([true, false]);
  });

  it('has the same names in the constant and in the definitions', () => {
    // GIVEN las dos fuentes de verdad
    // WHEN se comparan
    const same = READ_ONLY_TOOLS.map((tool) => tool.name).join() === READ_ONLY_TOOL_NAMES.join();

    // THEN coinciden
    expect(same).toBe(true);
  });
});

describe('ReadOnlyToolRegistry', () => {
  it('exposes the catalogue as its definitions', () => {
    // GIVEN el registro
    // WHEN se piden las definiciones
    const definitions = registry().definitions();

    // THEN son las del catálogo
    expect(definitions).toBe(READ_ONLY_TOOLS);
  });

  it('rejects a tool name outside the catalogue', async () => {
    // GIVEN un nombre fuera del catálogo
    // WHEN se ejecuta
    const run = registry().execute({ name: 'deleteInventory', args: {} });

    // THEN lanza UnknownToolError
    await expect(run).rejects.toBeInstanceOf(UnknownToolError);
  });

  describe('getInventory', () => {
    it('returns the stock of every ingredient exactly as the dashboard exposes it', async () => {
      // GIVEN un dashboard con tomato en 1
      const reader = new FakeReader(dashboardFixture({ tomato: 1, meat: 4 }));

      // WHEN se consulta el inventario
      const result = (await registry(reader).execute({ name: 'getInventory', args: {} })) as {
        inventory: Array<{ ingredient: string; quantity: number }>;
      };

      // THEN las cifras son las del dashboard
      expect(result.inventory.filter((i) => ['tomato', 'meat'].includes(i.ingredient))).toEqual([
        { ingredient: 'tomato', quantity: 1 },
        { ingredient: 'meat', quantity: 4 },
      ]);
    });
  });

  describe('getOrdersSummary', () => {
    it('sums requested, delivered and failed dishes', async () => {
      // GIVEN dos pedidos
      const reader = new FakeReader(dashboardFixture(), [
        order({ orderId: 'a', quantity: 10, deliveredCount: 6, failedCount: 1 }),
        order({ orderId: 'b', quantity: 5, deliveredCount: 2, failedCount: 0 }),
      ]);

      // WHEN se resumen
      const result = await registry(reader).execute({ name: 'getOrdersSummary', args: {} });

      // THEN los totales cuadran
      expect(result).toMatchObject({ count: 2, dishesRequested: 15, dishesDelivered: 8, dishesFailed: 1 });
    });

    it('asks the reader for more orders when the range is "all"', async () => {
      // GIVEN 30 pedidos
      const orders = Array.from({ length: 30 }, (_unused, index) => order({ orderId: `o-${index}` }));
      const reader = new FakeReader(dashboardFixture(), orders);

      // WHEN se pide el rango "all"
      const result = (await registry(reader).execute({
        name: 'getOrdersSummary',
        args: { range: 'all' },
      })) as { count: number };

      // THEN devuelve los 30 (el rango reciente se limita a 20)
      expect(result.count).toBe(30);
    });

    it('limits the default range to the 20 most recent orders', async () => {
      // GIVEN 30 pedidos
      const orders = Array.from({ length: 30 }, (_unused, index) => order({ orderId: `o-${index}` }));
      const reader = new FakeReader(dashboardFixture(), orders);

      // WHEN se pide sin rango
      const result = (await registry(reader).execute({ name: 'getOrdersSummary', args: {} })) as {
        count: number;
      };

      // THEN devuelve 20
      expect(result.count).toBe(20);
    });
  });

  describe('getPurchaseHistory', () => {
    const reader = () =>
      new FakeReader(dashboardFixture(), [], [
        purchase({ purchaseId: '1', ingredient: 'tomato', status: 'SUCCESS', quantitySold: 4 }),
        purchase({ purchaseId: '2', ingredient: 'tomato', status: 'NOT_AVAILABLE', quantitySold: 0 }),
        purchase({ purchaseId: '3', ingredient: 'lemon', status: 'UPSTREAM_ERROR', quantitySold: 0 }),
      ]);

    it('counts successes, unavailable answers and upstream errors', async () => {
      // GIVEN tres intentos de compra de distinto resultado
      // WHEN se consulta todo el historial
      const result = await registry(reader()).execute({ name: 'getPurchaseHistory', args: {} });

      // THEN los contadores cuadran
      expect(result).toMatchObject({
        attempts: 3,
        successful: 1,
        notAvailable: 1,
        upstreamErrors: 1,
        unitsBought: 4,
        ingredient: 'todos',
      });
    });

    it('filters by ingredient case-insensitively', async () => {
      // GIVEN el historial anterior
      // WHEN se filtra por "TOMATO"
      const result = await registry(reader()).execute({
        name: 'getPurchaseHistory',
        args: { ingredient: 'TOMATO' },
      });

      // THEN solo cuenta los 2 intentos de tomato
      expect(result).toMatchObject({ ingredient: 'tomato', attempts: 2 });
    });

    it('tells the model when the ingredient is not one of the ten', async () => {
      // GIVEN un ingrediente inventado
      // WHEN se consulta
      const result = await registry(reader()).execute({
        name: 'getPurchaseHistory',
        args: { ingredient: 'unicorn' },
      });

      // THEN devuelve un error legible en lugar de datos
      expect(result).toEqual({
        error: '"unicorn" no es uno de los 10 ingredientes del restaurante.',
      });
    });

    it('ignores a non-string ingredient argument', async () => {
      // GIVEN un argumento de tipo incorrecto
      // WHEN se consulta
      const result = await registry(reader()).execute({
        name: 'getPurchaseHistory',
        args: { ingredient: 42 },
      });

      // THEN se trata como "sin filtro"
      expect(result).toMatchObject({ ingredient: 'todos', attempts: 3 });
    });
  });

  describe('getRecipes', () => {
    it('returns the six recipes', async () => {
      // GIVEN el registro
      // WHEN se consultan las recetas
      const result = await registry().execute({ name: 'getRecipes', args: {} });

      // THEN son 6
      expect(result).toMatchObject({ count: 6 });
    });
  });

  describe('getDishStatus', () => {
    const reader = () =>
      new FakeReader(
        dashboardFixture(
          {},
          {
            dishesInProgress: [
              dish(1, { status: 'PURCHASING' }),
              dish(2, { status: 'PURCHASING' }),
              dish(3, { status: 'PREPARING' }),
            ],
            stats: { totalDelivered: 9, totalInProgress: 3, totalFailed: 1, p95DeliveryMs: 0 },
          },
        ),
      );

    it('counts the dishes by status, including delivered and failed from the stats', async () => {
      // GIVEN 2 comprando, 1 preparando, 9 entregados y 1 fallido
      // WHEN se consulta sin filtro
      const result = (await registry(reader()).execute({ name: 'getDishStatus', args: {} })) as {
        countByStatus: Record<string, number>;
      };

      // THEN los conteos son los del dashboard
      expect(result.countByStatus).toEqual({ PURCHASING: 2, PREPARING: 1, DELIVERED: 9, FAILED: 1 });
    });

    it('filters the detail by status regardless of letter case', async () => {
      // GIVEN el mismo estado
      // WHEN se filtra por "purchasing"
      const result = await registry(reader()).execute({
        name: 'getDishStatus',
        args: { status: 'purchasing' },
      });

      // THEN devuelve los 2 platos comprando
      expect(result).toMatchObject({ filter: 'PURCHASING', matching: 2 });
    });

    it('tells the model when the status is not valid', async () => {
      // GIVEN un estado inventado
      // WHEN se consulta
      const result = await registry(reader()).execute({
        name: 'getDishStatus',
        args: { status: 'EXPLODED' },
      });

      // THEN devuelve un error legible
      expect(result).toEqual({ error: '"EXPLODED" no es un estado válido de plato.' });
    });
  });
});
