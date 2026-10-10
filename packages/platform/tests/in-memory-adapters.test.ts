import { describe, expect, it } from 'vitest';
import { createEvent, InvalidEventError, isDomainError, UpstreamUnavailableError } from '../src/index.js';
import {
  FixedClock,
  InMemoryEventBus,
  InMemoryIdempotencyStore,
  ScriptedRandomSource,
  SequentialIdGenerator,
} from '../src/testing.js';

const outbound = (eventType: 'DishDelivered', groupId: string) => ({
  envelope: createEvent(
    eventType,
    {
      dishId: 'd',
      orderId: 'o',
      recipeId: 'classic-burger',
      deliveredAt: '2026-01-01T00:00:00.000Z',
    },
    { correlationId: 'o' },
    { clock: new FixedClock(), ids: new SequentialIdGenerator() },
  ),
  groupId,
});

describe('InMemoryIdempotencyStore', () => {
  it('claims a key the first time', async () => {
    // GIVEN un store vacío
    const store = new InMemoryIdempotencyStore();

    // WHEN se reclama una clave
    const claim = await store.claim('svc#1');

    // THEN la reclamación es exitosa
    expect(claim.claimed).toBe(true);
  });

  it('refuses a key that was already claimed and returns the stored value', async () => {
    // GIVEN una clave reclamada con un valor
    const store = new InMemoryIdempotencyStore();
    await store.claim('svc#1', 'order-9');

    // WHEN se reclama otra vez
    const claim = await store.claim('svc#1', 'order-10');

    // THEN se rechaza y devuelve el valor del primero
    expect(claim).toEqual({ claimed: false, value: 'order-9' });
  });

  it('allows claiming again after a release', async () => {
    // GIVEN una clave reclamada y liberada
    const store = new InMemoryIdempotencyStore();
    await store.claim('svc#1');
    await store.release('svc#1');

    // WHEN se reclama de nuevo
    const claim = await store.claim('svc#1');

    // THEN vuelve a ser la primera vez
    expect(claim.claimed).toBe(true);
  });

  it('reports how many keys it holds', async () => {
    // GIVEN dos claves distintas
    const store = new InMemoryIdempotencyStore();
    await store.claim('a');
    await store.claim('b');

    // WHEN se consulta el tamaño
    const size = store.size;

    // THEN son dos
    expect(size).toBe(2);
  });
});

describe('InMemoryEventBus', () => {
  it('records published messages and filters them by event type', async () => {
    // GIVEN un bus con un mensaje publicado
    const bus = new InMemoryEventBus();
    await bus.publish(outbound('DishDelivered', 'order-1'));

    // WHEN se filtra por tipo
    const delivered = bus.ofType('DishDelivered');

    // THEN aparece
    expect(delivered).toHaveLength(1);
  });

  it('records a batch published with publishAll', async () => {
    // GIVEN un lote de dos mensajes
    const bus = new InMemoryEventBus();

    // WHEN se publica
    await bus.publishAll([outbound('DishDelivered', 'a'), outbound('DishDelivered', 'b')]);

    // THEN se guardan ambos
    expect(bus.published).toHaveLength(2);
  });

  it('forgets everything on clear', async () => {
    // GIVEN un bus con mensajes
    const bus = new InMemoryEventBus();
    await bus.publish(outbound('DishDelivered', 'a'));

    // WHEN se limpia
    bus.clear();

    // THEN queda vacío
    expect(bus.published).toHaveLength(0);
  });
});

describe('deterministic adapters', () => {
  it('FixedClock only moves when advanced', () => {
    // GIVEN un reloj fijo
    const clock = new FixedClock('2026-01-01T00:00:00.000Z');

    // WHEN se avanza 1500 ms
    clock.advance(1500);

    // THEN refleja exactamente ese avance
    expect(clock.nowIso()).toBe('2026-01-01T00:00:01.500Z');
  });

  it('FixedClock exposes epoch seconds', () => {
    // GIVEN el epoch Unix
    const clock = new FixedClock('1970-01-01T00:01:00.000Z');

    // WHEN se leen los segundos
    const seconds = clock.epochSeconds();

    // THEN son 60
    expect(seconds).toBe(60);
  });

  it('SequentialIdGenerator yields unique uuid-shaped ids in order', () => {
    // GIVEN un generador secuencial
    const ids = new SequentialIdGenerator();

    // WHEN se piden dos ids
    const pair = [ids.next(), ids.next()];

    // THEN son distintos y con forma de UUID v7
    expect(pair).toEqual([
      '00000000-0000-7000-8000-000000000001',
      '00000000-0000-7000-8000-000000000002',
    ]);
  });

  it('ScriptedRandomSource cycles through its script', () => {
    // GIVEN un guion de dos valores
    const random = new ScriptedRandomSource([0.1, 0.9]);

    // WHEN se piden tres
    const draws = [random.next(), random.next(), random.next()];

    // THEN el guion se repite
    expect(draws).toEqual([0.1, 0.9, 0.1]);
  });
});

describe('domain errors', () => {
  it('flags domain errors and nothing else', () => {
    // GIVEN un error de dominio y uno genérico
    const domain = new UpstreamUnavailableError('plaza caída');
    const generic = new Error('x');

    // WHEN se clasifican
    const result = [isDomainError(domain), isDomainError(generic)];

    // THEN solo el primero es de dominio
    expect(result).toEqual([true, false]);
  });

  it('InvalidEventError carries a stable code', () => {
    // GIVEN un evento inválido
    const error = new InvalidEventError('DishCreated', 'falta dishId');

    // WHEN se lee su código
    const code = error.code;

    // THEN es INVALID_EVENT
    expect(code).toBe('INVALID_EVENT');
  });
});
