import { describe, expect, it } from 'vitest';
import { InvalidEventError } from '../src/domain/errors.js';
import { createEvent, parseEnvelope, parsePayload } from '../src/domain/event-factory.js';
import { FixedClock, SequentialIdGenerator } from '../src/testing.js';

const deps = () => ({
  clock: new FixedClock('2026-01-01T00:00:00.000Z'),
  ids: new SequentialIdGenerator(),
});

const deliveredPayload = {
  dishId: 'dish-1',
  orderId: 'order-1',
  recipeId: 'classic-burger',
  deliveredAt: '2026-01-01T00:00:00.000Z',
};

describe('createEvent', () => {
  it('builds an envelope stamped by the injected clock and id generator', () => {
    // GIVEN un reloj fijo y un generador secuencial
    // WHEN se crea un evento válido
    const event = createEvent(
      'DishDelivered',
      deliveredPayload,
      { correlationId: 'order-1', causationId: 'parent-1' },
      deps(),
    );

    // THEN el sobre es determinista
    expect(event).toEqual({
      eventId: '00000000-0000-7000-8000-000000000001',
      eventType: 'DishDelivered',
      version: 1,
      occurredAt: '2026-01-01T00:00:00.000Z',
      correlationId: 'order-1',
      causationId: 'parent-1',
      payload: deliveredPayload,
    });
  });

  it('uses its own eventId as causationId when there is no parent event', () => {
    // GIVEN un evento raíz sin causationId
    // WHEN se crea
    const event = createEvent('DishDelivered', deliveredPayload, { correlationId: 'order-1' }, deps());

    // THEN la causa es el propio evento
    expect(event.causationId).toBe(event.eventId);
  });

  it('rejects a payload that violates its contract', () => {
    // GIVEN un payload sin deliveredAt
    const invalid = { dishId: 'dish-1', orderId: 'order-1', recipeId: 'classic-burger' };

    // WHEN se intenta crear el evento
    const build = (): unknown =>
      createEvent('DishDelivered', invalid, { correlationId: 'order-1' }, deps());

    // THEN falla con un error de dominio, no con un 500
    expect(build).toThrow(InvalidEventError);
  });
});

describe('parseEnvelope', () => {
  it('accepts a well formed envelope', () => {
    // GIVEN un sobre válido producido por createEvent
    const raw = createEvent('DishDelivered', deliveredPayload, { correlationId: 'order-1' }, deps());

    // WHEN se parsea
    const parsed = parseEnvelope(JSON.parse(JSON.stringify(raw)));

    // THEN conserva el tipo de evento
    expect(parsed.eventType).toBe('DishDelivered');
  });

  it('rejects an envelope whose eventId is not a uuid', () => {
    // GIVEN un sobre con eventId inválido
    const raw = {
      eventId: 'not-a-uuid',
      eventType: 'DishDelivered',
      version: 1,
      occurredAt: '2026-01-01T00:00:00.000Z',
      correlationId: 'order-1',
      causationId: 'order-1',
      payload: {},
    };

    // WHEN se parsea
    const parse = (): unknown => parseEnvelope(raw);

    // THEN es un mensaje envenenado
    expect(parse).toThrow(InvalidEventError);
  });
});

describe('parsePayload', () => {
  it('returns the typed payload of a valid envelope', () => {
    // GIVEN un sobre válido
    const envelope = createEvent('DishDelivered', deliveredPayload, { correlationId: 'order-1' }, deps());

    // WHEN se extrae el payload
    const payload = parsePayload('DishDelivered', envelope);

    // THEN es el payload original
    expect(payload).toEqual(deliveredPayload);
  });

  it('rejects an envelope whose payload does not match the requested type', () => {
    // GIVEN un sobre de DishDelivered leído como OrderPlaced
    const envelope = createEvent('DishDelivered', deliveredPayload, { correlationId: 'order-1' }, deps());

    // WHEN se extrae con el tipo equivocado
    const extract = (): unknown => parsePayload('OrderPlaced', envelope);

    // THEN se rechaza
    expect(extract).toThrow(InvalidEventError);
  });
});
