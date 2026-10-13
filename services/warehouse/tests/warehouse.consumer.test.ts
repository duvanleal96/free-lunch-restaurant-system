import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import type { EventType } from '@restaurant/contracts';
import { createEvent } from '@restaurant/platform';
import {
  FixedClock,
  InMemoryEventBus,
  InMemoryIdempotencyStore,
  InMemoryRetryScheduler,
  ScriptedRandomSource,
  SequentialIdGenerator,
} from '@restaurant/platform/testing';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CompensateDishUseCase } from '../src/application/compensate-dish.use-case.js';
import { ReserveIngredientsUseCase } from '../src/application/reserve-ingredients.use-case.js';
import { RestockIngredientUseCase } from '../src/application/restock-ingredient.use-case.js';
import { InMemoryInventoryRepository } from '../src/infrastructure/persistence/in-memory-inventory.repository.js';
import { buildRecord, silentLogger, sqsEvent } from './support.js';

/**
 * El consumer real (`warehouse.consumer.ts`) construye su composition root al importarse.
 * Se sustituye ese root por uno en memoria: el enrutado por `eventType`, la idempotencia
 * y el backoff que se prueban aquí son los del código de producción, no una copia.
 */
const hoisted = vi.hoisted(() => ({ container: {} as Record<string, unknown> }));
vi.mock('../src/infrastructure/composition.js', () => ({
  getContainer: () => hoisted.container,
}));

const idempotency = new InMemoryIdempotencyStore();
const retryScheduler = new InMemoryRetryScheduler();
// Los eventId de los tests no se reinician nunca: la tabla de idempotencia es compartida.
const eventIds = new SequentialIdGenerator('11111111');
const clock = new FixedClock('2026-01-01T00:00:00.000Z');

let handler: (event: SQSEvent) => Promise<SQSBatchResponse>;
let repo: InMemoryInventoryRepository;
let bus: InMemoryEventBus;

const freshState = (initial: ConstructorParameters<typeof InMemoryInventoryRepository>[0]) => {
  repo = new InMemoryInventoryRepository(initial);
  bus = new InMemoryEventBus();
  const containerIds = new SequentialIdGenerator('ffffffff');
  Object.assign(hoisted.container, {
    bus,
    ids: containerIds,
    // El consumer necesita el reloj para crear eventos (p. ej. DishFailed al agotar
    // los intentos). Faltaba en el arnés y ese camino reventaba solo en los tests.
    clock,
    random: new ScriptedRandomSource([0.5]),
    env: { MAX_RESERVE_ATTEMPTS: 0, REQUEUE_AFTER_ATTEMPTS: 2 },
    seedInventory: { execute: async () => ({ created: 0, total: 10 }) },
    reserveIngredients: new ReserveIngredientsUseCase(repo, bus, clock, containerIds, silentLogger),
    restockIngredient: new RestockIngredientUseCase(repo, clock, silentLogger),
    compensateDish: new CompensateDishUseCase(repo, clock, silentLogger),
  });
};

const envelopeOf = (eventType: EventType, payload: unknown) =>
  createEvent(eventType, payload, { correlationId: 'order-1' }, { clock, ids: eventIds });

const dishCreatedEnvelope = (dishId: string, ingredient: 'meat' | 'tomato', quantity = 1) =>
  envelopeOf('DishCreated', {
    dishId,
    orderId: 'order-1',
    recipeId: 'test-recipe',
    ingredients: [{ ingredient, quantity }],
  });

describe('warehouse consumer', () => {
  beforeAll(async () => {
    Object.assign(hoisted.container, { idempotency, retryScheduler, logger: silentLogger });
    ({ handler } = await import('../src/infrastructure/events/warehouse.consumer.js'));
  });

  beforeEach(() => {
    freshState({ meat: 5, tomato: 0 });
  });

  describe('DishCreated', () => {
    it('replaying the same eventId produces a single effect', async () => {
      // GIVEN un DishCreated de 1 meat sobre un stock de 5, ya procesado una vez
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'meat'), { messageId: 'm-replay' });
      await handler(sqsEvent(record));

      // WHEN SQS reentrega exactamente el mismo mensaje (mismo eventId)
      await handler(sqsEvent(record));

      // THEN el inventario se descontó una sola vez
      expect(repo.quantityOf('meat')).toBe(4);
    });

    it('a replayed event does not publish a second IngredientsReserved', async () => {
      // GIVEN un DishCreated ya procesado
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'meat'), { messageId: 'm-replay-2' });
      await handler(sqsEvent(record));

      // WHEN se reentrega
      await handler(sqsEvent(record));

      // THEN solo existe un IngredientsReserved
      expect(bus.ofType('IngredientsReserved')).toHaveLength(1);
    });

    it('a replayed event is acknowledged, not sent back to the queue', async () => {
      // GIVEN un DishCreated ya procesado
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'meat'), { messageId: 'm-replay-3' });
      await handler(sqsEvent(record));

      // WHEN se reentrega
      const response = await handler(sqsEvent(record));

      // THEN no hay fallos de lote: el mensaje se confirma
      expect(response.batchItemFailures).toEqual([]);
    });

    it('acknowledges a reservation that succeeds', async () => {
      // GIVEN stock suficiente
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'meat'), { messageId: 'm-ok' });

      // WHEN se procesa
      const response = await handler(sqsEvent(record));

      // THEN se confirma sin reintento
      expect(response.batchItemFailures).toEqual([]);
    });

    it('insufficient stock sends the message back to the queue instead of failing the dish', async () => {
      // GIVEN un plato que necesita tomato y no hay ninguno
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), { messageId: 'm-short' });

      // WHEN se procesa por primera vez
      const response = await handler(sqsEvent(record));

      // THEN el mensaje vuelve a la cola (RN-08, RN-11)
      expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'm-short' }]);
    });

    it('schedules the retry with exponential backoff through the visibility timeout', async () => {
      // GIVEN el mismo faltante, con un guion de azar neutro
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), { messageId: 'm-backoff' });

      // WHEN se procesa
      await handler(sqsEvent(record));

      // THEN el reintento se programa a 1 s (500 ms redondeados hacia arriba)
      expect(
        retryScheduler.scheduled.filter((entry) => entry.receiptHandle === 'receipt-m-backoff'),
      ).toEqual([{ receiptHandle: 'receipt-m-backoff', delaySeconds: 1 }]);
    });

    it('republishes the dish after repeated shortages so it never reaches the DLQ', async () => {
      // GIVEN un plato en su 2.º intento (umbral de republicación)
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), {
        messageId: 'm-republish',
        receiveCount: 2,
      });

      // WHEN se procesa
      await handler(sqsEvent(record));

      // THEN el DishCreated se republica (reinicia ApproximateReceiveCount)
      expect(bus.ofType('DishCreated')).toHaveLength(1);
    });

    it('acknowledges the original message once it has been republished', async () => {
      // GIVEN un plato en su 2.º intento
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), {
        messageId: 'm-republish-ack',
        receiveCount: 2,
      });

      // WHEN se procesa
      const response = await handler(sqsEvent(record));

      // THEN el original se confirma: la copia republicada lo sustituye
      expect(response.batchItemFailures).toEqual([]);
    });

    it('keeps the stock untouched while waiting for the market', async () => {
      // GIVEN un faltante
      const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), { messageId: 'm-wait' });

      // WHEN se procesa
      await handler(sqsEvent(record));

      // THEN meat (que no se pidió) y tomato siguen intactos
      expect([repo.quantityOf('meat'), repo.quantityOf('tomato')]).toEqual([5, 0]);
    });

    it('never publishes DishFailed for a sustained shortage', async () => {
      // GIVEN seis entregas sucesivas del mismo faltante, cada una con su intento
      for (let attempt = 1; attempt <= 6; attempt += 1) {
        const record = buildRecord(dishCreatedEnvelope('dish-1', 'tomato'), {
          messageId: `m-sustained-${attempt}`,
          receiveCount: attempt,
        });
        await handler(sqsEvent(record));
      }

      // WHEN se revisa lo publicado
      const failed = bus.ofType('DishFailed');

      // THEN la falta de stock nunca falla un plato (RN-08)
      expect(failed).toHaveLength(0);
    });
  });

  describe('tope de intentos agotado', () => {
    /**
     * Regresión de un plato perdido EN SILENCIO, encontrado en el despliegue real.
     *
     * Al agotar `MAX_RESERVE_ATTEMPTS` el consumer solo hacía `ack`: confirmaba el
     * mensaje y lo descartaba sin marcar el plato ni avisar a nadie. El plato se
     * quedaba en PURCHASING para siempre, el pedido nunca llegaba a COMPLETED y
     * `totalFailed` seguía en 0 — justo lo que RN-11 prohíbe.
     *
     * El camino nunca se ejecutaba mientras el tope fue ilimitado (0). Ponerle un
     * número para acotar el bucle recursivo lo destapó.
     */
    it('publishes DishFailed instead of dropping the dish in silence', async () => {
      // GIVEN un tope bajo y un plato que pide más stock del que existe
      Object.assign(hoisted.container, { env: { MAX_RESERVE_ATTEMPTS: 2, REQUEUE_AFTER_ATTEMPTS: 2 } });

      // WHEN llega con los intentos ya agotados
      await handler(sqsEvent(buildRecord(
        dishCreatedEnvelope('dish-doomed', 'meat', 6),
        { messageId: 'm-exhausted', receiveCount: 5 },
      )));

      // THEN el plato falla explícitamente: la saga puede compensar y el pedido cerrarse
      expect(bus.ofType('DishFailed')).toHaveLength(1);
    });

    it('acknowledges the message so it does not loop forever', async () => {
      // GIVEN el mismo escenario
      Object.assign(hoisted.container, { env: { MAX_RESERVE_ATTEMPTS: 2, REQUEUE_AFTER_ATTEMPTS: 2 } });

      // WHEN se procesa con los intentos agotados
      const response = await handler(sqsEvent(buildRecord(
        dishCreatedEnvelope('dish-doomed-2', 'meat', 6),
        { messageId: 'm-exhausted-2', receiveCount: 5 },
      )));

      // THEN se confirma: el tope existe precisamente para cortar el bucle
      expect(response.batchItemFailures).toEqual([]);
    });
  });

  describe('IngredientsPurchased', () => {
    it('adds the bought quantity to the stock', async () => {
      // GIVEN una compra de 4 tomato
      const record = buildRecord(
        envelopeOf('IngredientsPurchased', { ingredient: 'tomato', quantity: 4, purchaseId: 'p-1' }),
        { messageId: 'm-restock' },
      );

      // WHEN se procesa
      await handler(sqsEvent(record));

      // THEN el stock de tomato es 4
      expect(repo.quantityOf('tomato')).toBe(4);
    });

    it('replaying a purchase event restocks only once', async () => {
      // GIVEN una compra ya aplicada
      const record = buildRecord(
        envelopeOf('IngredientsPurchased', { ingredient: 'tomato', quantity: 4, purchaseId: 'p-2' }),
        { messageId: 'm-restock-replay' },
      );
      await handler(sqsEvent(record));

      // WHEN se reentrega
      await handler(sqsEvent(record));

      // THEN no se repone dos veces
      expect(repo.quantityOf('tomato')).toBe(4);
    });
  });

  describe('DishFailed', () => {
    it('failed dish compensates by returning ingredients', async () => {
      // GIVEN un plato que ya reservó 1 meat (stock 4)
      await handler(
        sqsEvent(buildRecord(dishCreatedEnvelope('dish-9', 'meat'), { messageId: 'm-reserve' })),
      );
      const failure = buildRecord(
        envelopeOf('DishFailed', { dishId: 'dish-9', orderId: 'order-1', reason: 'timeout' }),
        { messageId: 'm-compensate' },
      );

      // WHEN llega DishFailed
      await handler(sqsEvent(failure));

      // THEN el meat vuelve a 5
      expect(repo.quantityOf('meat')).toBe(5);
    });
  });

  describe('other events', () => {
    it('acknowledges PurchaseFailed without touching the stock', async () => {
      // GIVEN un PurchaseFailed (la cola de la bodega también lo recibe)
      const record = buildRecord(
        envelopeOf('PurchaseFailed', {
          ingredient: 'tomato',
          purchaseId: 'p-3',
          reason: 'NOT_AVAILABLE',
          attempt: 1,
        }),
        { messageId: 'm-purchase-failed' },
      );

      // WHEN se procesa
      const response = await handler(sqsEvent(record));

      // THEN se confirma
      expect(response.batchItemFailures).toEqual([]);
    });

    it('ignores event types it does not own', async () => {
      // GIVEN un DishDelivered que no es de la bodega
      const record = buildRecord(
        envelopeOf('DishDelivered', {
          dishId: 'dish-1',
          orderId: 'order-1',
          recipeId: 'classic-burger',
          deliveredAt: '2026-01-01T00:00:00.000Z',
        }),
        { messageId: 'm-other' },
      );

      // WHEN se procesa
      const response = await handler(sqsEvent(record));

      // THEN se confirma sin efecto
      expect(response.batchItemFailures).toEqual([]);
    });
  });
});
