import { describe, expect, it } from 'vitest';
import type { InventoryRepository } from '../src/domain/ports/inventory-repository.port.js';
import { dishCreated, harness, InterleavingInventory } from './support.js';

const burgerLike = [
  { ingredient: 'meat', quantity: 1 },
  { ingredient: 'cheese', quantity: 1 },
  { ingredient: 'tomato', quantity: 1 },
] as const;

describe('ReserveIngredientsUseCase', () => {
  describe('under 100 concurrent reservations of 1 meat with a stock of 5 (CRITERIO-2.5)', () => {
    const scenario = async () => {
      let interleaved: InterleavingInventory | undefined;
      const h = harness({ meat: 5 }, (repo) => {
        interleaved = new InterleavingInventory(repo, 'meat');
        return interleaved;
      });
      const inner = h.repo;
      const outcomes = await Promise.all(
        Array.from({ length: 100 }, (_unused, index) =>
          h.reserve.execute({
            dish: dishCreated(`dish-${index}`, [{ ingredient: 'meat', quantity: 1 }]),
            causationId: 'cause-1',
            attempt: 1,
          }),
        ),
      );
      return { outcomes, bus: h.bus, interleaved: interleaved as InterleavingInventory, inner };
    };

    it('inventory never goes negative under 100 concurrent reservations', async () => {
      // GIVEN la bodega con exactamente 5 unidades de meat y 100 platos que piden 1 cada uno
      // WHEN las 100 reservas se procesan en paralelo, entrelazadas
      const { interleaved } = await scenario();

      // THEN el stock más bajo observado tras cualquier reserva es 0, nunca negativo
      expect(Math.min(...interleaved.observedStock)).toBe(0);
    });

    it('exactly 5 reservations succeed', async () => {
      // GIVEN el escenario de 100 reservas contra 5 unidades
      // WHEN se procesan en paralelo
      const { outcomes } = await scenario();

      // THEN exactamente 5 tienen éxito
      expect(outcomes.filter((outcome) => outcome.kind === 'reserved')).toHaveLength(5);
    });

    it('the other 95 reservations publish IngredientsShortage', async () => {
      // GIVEN el escenario de 100 reservas contra 5 unidades
      // WHEN se procesan en paralelo
      const { bus } = await scenario();

      // THEN se publican 95 faltantes
      expect(bus.ofType('IngredientsShortage')).toHaveLength(95);
    });

    it('meat ends at exactly zero', async () => {
      // GIVEN el escenario de 100 reservas contra 5 unidades
      // WHEN se procesan en paralelo
      const { inner } = await scenario();

      // THEN el stock final es 0
      expect(inner.quantityOf('meat')).toBe(0);
    });

    it('every shortage is routed by ingredient so the market serialises purchases', async () => {
      // GIVEN el escenario de 100 reservas contra 5 unidades
      // WHEN se procesan en paralelo
      const { bus } = await scenario();

      // THEN todos los faltantes comparten MessageGroupId = meat
      expect(new Set(bus.ofType('IngredientsShortage').map((m) => m.groupId))).toEqual(
        new Set(['meat']),
      );
    });

    it('a reserved dish never also reports a shortage', async () => {
      // GIVEN el escenario de 100 reservas contra 5 unidades
      // WHEN se procesan en paralelo
      const { bus } = await scenario();

      // THEN reservados + faltantes suman exactamente los 100 platos (ninguno se pierde)
      expect(
        bus.ofType('IngredientsReserved').length + bus.ofType('IngredientsShortage').length,
      ).toBe(100);
    });

  });

  describe('all-or-nothing reservation (CRITERIO-2.6)', () => {
    it('reservation is all-or-nothing when one ingredient is missing', async () => {
      // GIVEN stock de meat y cheese pero ninguno de tomato
      const { repo, reserve } = harness({ meat: 3, cheese: 3, tomato: 0 });
      const before = await repo.list();

      // WHEN se intenta reservar meat + cheese + tomato
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN el inventario queda exactamente como estaba
      expect(await repo.list()).toEqual(before);
    });

    it('does not discount meat when tomato is missing', async () => {
      // GIVEN stock de meat y cheese pero ninguno de tomato
      const { repo, reserve } = harness({ meat: 3, cheese: 3, tomato: 0 });

      // WHEN se intenta la reserva
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN meat sigue en 3
      expect(repo.quantityOf('meat')).toBe(3);
    });

    it('publishes a shortage only for the missing ingredient', async () => {
      // GIVEN stock de meat y cheese pero ninguno de tomato
      const { bus, reserve } = harness({ meat: 3, cheese: 3, tomato: 0 });

      // WHEN se intenta la reserva
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN el único faltante publicado es tomato ×1
      expect(bus.ofType('IngredientsShortage').map((m) => m.envelope.payload)).toEqual([
        { dishId: 'dish-1', orderId: 'order-1', missing: [{ ingredient: 'tomato', quantity: 1, required: 1 }], attempt: 1 },
      ]);
    });

    it('publishes one shortage event per missing ingredient, each in its own ingredient group', async () => {
      // GIVEN stock de meat pero ni cheese ni tomato
      const { bus, reserve } = harness({ meat: 3, cheese: 0, tomato: 0 });

      // WHEN se intenta la reserva
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN hay un evento por ingrediente faltante, agrupado por ingrediente
      expect(bus.ofType('IngredientsShortage').map((m) => m.groupId)).toEqual(['cheese', 'tomato']);
    });

    it('two dishes with crossed ingredients both make progress', async () => {
      // GIVEN una unidad de meat y una de cheese; el plato A las pide en un orden y el B en el contrario
      const { repo, bus, reserve } = harness({ meat: 1, cheese: 1 });
      const dishA = dishCreated('dish-a', [
        { ingredient: 'meat', quantity: 1 },
        { ingredient: 'cheese', quantity: 1 },
      ]);
      const dishB = dishCreated('dish-b', [
        { ingredient: 'cheese', quantity: 1 },
        { ingredient: 'meat', quantity: 1 },
      ]);

      // WHEN ambos se reservan a la vez
      await Promise.all([
        reserve.execute({ dish: dishA, causationId: 'c-a', attempt: 1 }),
        reserve.execute({ dish: dishB, causationId: 'c-b', attempt: 1 }),
      ]);

      // THEN uno se lleva ambos ingredientes (progreso) y nadie retiene medio inventario:
      // sin reserva atómica cada plato habría retenido uno y ambos quedarían bloqueados
      expect({
        reserved: bus.ofType('IngredientsReserved').length,
        meat: repo.quantityOf('meat'),
        cheese: repo.quantityOf('cheese'),
      }).toEqual({ reserved: 1, meat: 0, cheese: 0 });
    });
  });

  describe('when stock suffices (CRITERIO-2.1)', () => {
    it('publishes IngredientsReserved grouped by dishId', async () => {
      // GIVEN stock suficiente
      const { bus, reserve } = harness({ meat: 5, cheese: 5, tomato: 5 });

      // WHEN se reserva
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN se publica IngredientsReserved con MessageGroupId = dishId
      expect(bus.ofType('IngredientsReserved').map((m) => m.groupId)).toEqual(['dish-1']);
    });

    it('discounts every ingredient of the recipe in a single operation', async () => {
      // GIVEN 5 unidades de cada ingrediente
      const { repo, reserve } = harness({ meat: 5, cheese: 5, tomato: 5 });

      // WHEN se reserva un plato
      await reserve.execute({
        dish: dishCreated('dish-1', burgerLike),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN los tres bajan a 4
      expect([repo.quantityOf('meat'), repo.quantityOf('cheese'), repo.quantityOf('tomato')]).toEqual([
        4, 4, 4,
      ]);
    });

    it('sums repeated ingredients before discounting', async () => {
      // GIVEN una receta que repite rice (1 + 1)
      const { repo, reserve } = harness({ rice: 5 });

      // WHEN se reserva
      await reserve.execute({
        dish: dishCreated('dish-1', [
          { ingredient: 'rice', quantity: 1 },
          { ingredient: 'rice', quantity: 1 },
        ]),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN se descuentan 2 unidades
      expect(repo.quantityOf('rice')).toBe(3);
    });

    it('stamps IngredientsReserved with the causation of the DishCreated that triggered it', async () => {
      // GIVEN stock suficiente
      const { bus, reserve } = harness({ meat: 5 });

      // WHEN se reserva con causationId conocido
      await reserve.execute({
        dish: dishCreated('dish-1', [{ ingredient: 'meat', quantity: 1 }]),
        causationId: 'dish-created-event',
        attempt: 1,
      });

      // THEN el evento resultante apunta a su causa
      expect(bus.ofType('IngredientsReserved')[0]?.envelope.causationId).toBe('dish-created-event');
    });
  });

  describe('when only part of the stock is missing (CRITERIO-2.2)', () => {
    it('reports only the shortfall, not the whole quantity', async () => {
      // GIVEN 1 unidad de tomato y una receta que requiere 2
      const { bus, reserve } = harness({ tomato: 1 });

      // WHEN se intenta la reserva
      await reserve.execute({
        dish: dishCreated('dish-1', [{ ingredient: 'tomato', quantity: 2 }]),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN IngredientsShortage pide solo 1 (RN-07)
      expect(
        bus.ofType('IngredientsShortage').map((m) => (m.envelope.payload as { missing: unknown }).missing),
      ).toEqual([[{ ingredient: 'tomato', quantity: 1, required: 2 }]]);
    });

    it('returns a shortage outcome with the number of missing ingredients', async () => {
      // GIVEN dos ingredientes agotados
      const { reserve } = harness({ meat: 0, cheese: 0 });

      // WHEN se intenta la reserva
      const outcome = await reserve.execute({
        dish: dishCreated('dish-1', [
          { ingredient: 'meat', quantity: 1 },
          { ingredient: 'cheese', quantity: 1 },
        ]),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN el resultado es shortage con 2 faltantes
      expect(outcome).toEqual({ kind: 'shortage', missingCount: 2 });
    });

    it('carries the delivery attempt in the shortage payload', async () => {
      // GIVEN un plato en su 3.er intento
      const { bus, reserve } = harness({ tomato: 0 });

      // WHEN falla la reserva
      await reserve.execute({
        dish: dishCreated('dish-1', [{ ingredient: 'tomato', quantity: 1 }]),
        causationId: 'cause-1',
        attempt: 3,
      });

      // THEN el payload registra attempt = 3
      expect((bus.ofType('IngredientsShortage')[0]?.envelope.payload as { attempt: number }).attempt).toBe(3);
    });
  });

  describe('replays and unexpected failures', () => {
    it('reserving the same dish twice discounts the stock only once', async () => {
      // GIVEN un plato ya reservado
      const { repo, reserve } = harness({ meat: 5 });
      const input = {
        dish: dishCreated('dish-1', [{ ingredient: 'meat', quantity: 1 }]),
        causationId: 'cause-1',
        attempt: 1,
      };
      await reserve.execute(input);

      // WHEN llega el mismo DishCreated otra vez
      await reserve.execute(input);

      // THEN el stock bajó una sola vez
      expect(repo.quantityOf('meat')).toBe(4);
    });

    it('a replayed reservation still reports the dish as reserved', async () => {
      // GIVEN un plato ya reservado
      const { reserve } = harness({ meat: 5 });
      const input = {
        dish: dishCreated('dish-1', [{ ingredient: 'meat', quantity: 1 }]),
        causationId: 'cause-1',
        attempt: 1,
      };
      await reserve.execute(input);

      // WHEN se reprocesa
      const outcome = await reserve.execute(input);

      // THEN el resultado sigue siendo reserved (la cocina puede haber perdido el evento)
      expect(outcome).toEqual({ kind: 'reserved' });
    });

    it('lets technical failures escape so the message is retried instead of lost', async () => {
      // GIVEN un repositorio que falla con un error técnico
      const broken: InventoryRepository = {
        reserve: () => Promise.reject(new Error('dynamo down')),
        restock: () => Promise.resolve(),
        compensate: () => Promise.resolve([]),
        findReservation: () => Promise.resolve(null),
        list: () => Promise.resolve([]),
        seed: () => Promise.resolve(0),
      };
      const { reserve } = harness({}, () => broken);

      // WHEN se intenta la reserva
      const attempt = reserve.execute({
        dish: dishCreated('dish-1', [{ ingredient: 'meat', quantity: 1 }]),
        causationId: 'cause-1',
        attempt: 1,
      });

      // THEN el error se propaga (SQS reentregará), no se disfraza de faltante
      await expect(attempt).rejects.toThrow('dynamo down');
    });
  });
});
