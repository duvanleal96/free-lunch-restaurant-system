import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import type { Ingredient } from '@restaurant/contracts';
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
import type { FakeMarketGateway, FakeMarketScript } from '../src/infrastructure/market/fake-market.gateway.js';
import {
  buildRecord,
  fakeMarket,
  marketHarness,
  silentLogger,
  sqsEvent,
  type MarketHarness,
} from './support.js';

/**
 * Igual que en warehouse: el consumer real construye su composition root al importarse,
 * así que se sustituye por uno en memoria. La plaza es SIEMPRE `FakeMarketGateway`.
 */
const hoisted = vi.hoisted(() => ({ container: {} as Record<string, unknown> }));
vi.mock('../src/infrastructure/composition.js', () => ({
  getContainer: () => hoisted.container,
}));

const idempotency = new InMemoryIdempotencyStore();
const retryScheduler = new InMemoryRetryScheduler();
const eventIds = new SequentialIdGenerator('33333333');
const clock = new FixedClock('2026-01-01T00:00:00.000Z');

let handler: (event: SQSEvent) => Promise<SQSBatchResponse>;
let market: FakeMarketGateway;
let h: MarketHarness;
let bus: InMemoryEventBus;

const freshState = (script: readonly FakeMarketScript[], stock: Partial<Record<Ingredient, number>>) => {
  market = fakeMarket(script);
  h = marketHarness({ gateway: market, stock });
  bus = h.bus;
  Object.assign(hoisted.container, {
    bus,
    ids: new SequentialIdGenerator('44444444'),
    random: new ScriptedRandomSource([0.5]),
    env: { REQUEUE_AFTER_ATTEMPTS: 2 },
    purchaseShortfall: h.useCase,
  });
};

/** `quantity` = lo que falta; `required` = total que pide la receta (por defecto, igual). */
const shortageEnvelope = (
  dishId = 'dish-1',
  ingredient: Ingredient = 'tomato',
  quantity = 1,
  required = quantity,
) =>
  createEvent(
    'IngredientsShortage',
    { dishId, orderId: 'order-1', missing: [{ ingredient, quantity, required }], attempt: 1 },
    { correlationId: 'order-1' },
    { clock, ids: eventIds },
  );

describe('market consumer', () => {
  beforeAll(async () => {
    Object.assign(hoisted.container, { idempotency, retryScheduler, logger: silentLogger });
    ({ handler } = await import('../src/infrastructure/events/market.consumer.js'));
  });

  beforeEach(() => {
    freshState([{ kind: 'sell', quantity: 4 }], { tomato: 0 });
  });

  it('quantitySold zero never marks the dish as FAILED', async () => {
    // GIVEN una plaza que responde quantitySold 0 de forma sostenida
    freshState([{ kind: 'unavailable' }], { tomato: 0 });

    // WHEN el mismo faltante llega seis veces seguidas (intentos 1..6)
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const record = buildRecord(shortageEnvelope(), {
        messageId: `m-zero-${attempt}`,
        receiveCount: attempt,
      });
      await handler(sqsEvent(record));
    }

    // THEN ningún plato pasa a FAILED por esta causa
    expect(bus.ofType('DishFailed')).toHaveLength(0);
  });

  it('keeps the shortage alive while the market has nothing: the message goes back to the queue', async () => {
    // GIVEN una plaza sin existencias
    freshState([{ kind: 'unavailable' }], { tomato: 0 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-zero-retry' });

    // WHEN se procesa el primer intento
    const response = await handler(sqsEvent(record));

    // THEN el mensaje se reencola (no se pierde ni se confirma)
    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'm-zero-retry' }]);
  });

  it('requeues with exponential backoff and jitter through the visibility timeout', async () => {
    // GIVEN una plaza sin existencias y azar neutro
    freshState([{ kind: 'unavailable' }], { tomato: 0 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-zero-backoff' });

    // WHEN se procesa el primer intento
    await handler(sqsEvent(record));

    // THEN el backoff programado es de 1 s sobre ese mensaje
    expect(
      retryScheduler.scheduled.filter((entry) => entry.receiptHandle === 'receipt-m-zero-backoff'),
    ).toEqual([{ receiptHandle: 'receipt-m-zero-backoff', delaySeconds: 1 }]);
  });

  it('republishes the shortage after repeated failures so it never reaches the DLQ', async () => {
    // GIVEN una plaza sin existencias y un mensaje en su 2.º intento
    freshState([{ kind: 'unavailable' }], { tomato: 0 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-zero-republish', receiveCount: 2 });

    // WHEN se procesa
    await handler(sqsEvent(record));

    // THEN el faltante se republica con groupId = ingrediente y el contador incrementado
    expect(
      bus.ofType('IngredientsShortage').map((m) => [m.groupId, (m.envelope.payload as { attempt: number }).attempt]),
    ).toEqual([['tomato', 3]]);
  });

  it('acknowledges the original message once it has been republished', async () => {
    // GIVEN una plaza sin existencias y un mensaje en su 2.º intento
    freshState([{ kind: 'unavailable' }], { tomato: 0 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-zero-republish-ack', receiveCount: 2 });

    // WHEN se procesa
    const response = await handler(sqsEvent(record));

    // THEN el original se confirma
    expect(response.batchItemFailures).toEqual([]);
  });

  it('completes the purchase as soon as the market has stock again', async () => {
    // GIVEN una plaza que falla una vez y luego vende
    freshState([{ kind: 'unavailable' }, { kind: 'sell', quantity: 4 }], { tomato: 0 });
    await handler(sqsEvent(buildRecord(shortageEnvelope(), { messageId: 'm-first' })));

    // WHEN el reintento llega (mismo faltante, nuevo intento)
    const response = await handler(
      sqsEvent(buildRecord(shortageEnvelope(), { messageId: 'm-second', receiveCount: 2 })),
    );

    // THEN se compra y el mensaje se confirma
    expect({ failures: response.batchItemFailures, purchased: bus.ofType('IngredientsPurchased').length }).toEqual({
      failures: [],
      purchased: 1,
    });
  });

  it('acknowledges a purchase that succeeds', async () => {
    // GIVEN una plaza que vende
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-sell' });

    // WHEN se procesa
    const response = await handler(sqsEvent(record));

    // THEN se confirma sin reintento
    expect(response.batchItemFailures).toEqual([]);
  });

  it('discards the message without calling the market when the stock already covers it', async () => {
    // GIVEN stock suficiente en la bodega
    freshState([{ kind: 'sell', quantity: 4 }], { tomato: 5 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-covered' });

    // WHEN llega el faltante
    const response = await handler(sqsEvent(record));

    // THEN se confirma y la plaza no recibió ninguna llamada
    expect({ failures: response.batchItemFailures, calls: market.calls.length }).toEqual({
      failures: [],
      calls: 0,
    });
  });

  it('buys when the stock is partial: 1 in the warehouse and the recipe needs 2 (CRITERIO-2.2)', async () => {
    // GIVEN stock 1 de tomato y un faltante de 1 sobre un total requerido de 2
    freshState([{ kind: 'sell', quantity: 4 }], { tomato: 1 });
    const record = buildRecord(shortageEnvelope('dish-1', 'tomato', 1, 2), { messageId: 'm-partial' });

    // WHEN el market procesa el faltante
    await handler(sqsEvent(record));

    // THEN llama a la plaza (antes lo descartaba como "ya cubierto" y el plato quedaba bloqueado)
    expect(market.calls).toEqual(['tomato']);
  });

  it('requeues the message when the market is unreachable instead of sending it to the DLQ', async () => {
    // GIVEN una plaza caída
    freshState([{ kind: 'error' }], { tomato: 0 });
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-error' });

    // WHEN se procesa
    const response = await handler(sqsEvent(record));

    // THEN vuelve a la cola con backoff (fallo transitorio)
    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'm-error' }]);
  });

  it('replaying the same eventId calls the market only once', async () => {
    // GIVEN un faltante ya comprado
    const record = buildRecord(shortageEnvelope(), { messageId: 'm-replay' });
    await handler(sqsEvent(record));

    // WHEN SQS reentrega el mismo eventId
    await handler(sqsEvent(record));

    // THEN la plaza se llamó una sola vez
    expect(market.calls).toHaveLength(1);
  });

  it('ignores event types it does not own', async () => {
    // GIVEN un DishDelivered en la cola del market
    const envelope = createEvent(
      'DishDelivered',
      {
        dishId: 'dish-1',
        orderId: 'order-1',
        recipeId: 'classic-burger',
        deliveredAt: '2026-01-01T00:00:00.000Z',
      },
      { correlationId: 'order-1' },
      { clock, ids: eventIds },
    );

    // WHEN se procesa
    const response = await handler(sqsEvent(buildRecord(envelope, { messageId: 'm-other' })));

    // THEN se confirma sin llamar a la plaza
    expect({ failures: response.batchItemFailures, calls: market.calls.length }).toEqual({
      failures: [],
      calls: 0,
    });
  });
});
