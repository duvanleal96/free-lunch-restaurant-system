import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ack,
  attemptAttributes,
  createSqsConsumer,
  readAttempt,
  retryIn,
  type ConsumerContext,
  type ConsumerOutcome,
} from '../src/infrastructure/events/sqs-consumer.js';
import {
  InMemoryIdempotencyStore,
  InMemoryRetryScheduler,
} from '../src/testing.js';
import { buildEnvelope, buildRecord, buildSqsEvent, silentLogger } from './support/sqs.js';

describe('createSqsConsumer', () => {
  let idempotency: InMemoryIdempotencyStore;
  let scheduler: InMemoryRetryScheduler;

  beforeEach(() => {
    idempotency = new InMemoryIdempotencyStore();
    scheduler = new InMemoryRetryScheduler();
  });

  const consumerWith = (
    handle: (context: ConsumerContext) => Promise<ConsumerOutcome | void>,
  ) =>
    createSqsConsumer({
      idempotency,
      retryScheduler: scheduler,
      logger: silentLogger,
      handle,
    });

  it('replaying the same eventId produces a single effect', async () => {
    // GIVEN un consumer cuyo efecto es contar ejecuciones, y un evento ya procesado
    const effect = vi.fn().mockResolvedValue(undefined);
    const handler = consumerWith(async () => {
      await effect();
      return ack;
    });
    const event = buildSqsEvent(buildRecord(buildEnvelope()));
    await handler(event);

    // WHEN SQS reentrega el mismo eventId
    await handler(event);

    // THEN el efecto se ejecutó una sola vez
    expect(effect).toHaveBeenCalledTimes(1);
  });

  it('acknowledges a duplicate delivery without reporting a batch failure', async () => {
    // GIVEN un evento ya procesado
    const handler = consumerWith(async () => ack);
    const event = buildSqsEvent(buildRecord(buildEnvelope()));
    await handler(event);

    // WHEN llega la reentrega
    const response = await handler(event);

    // THEN el mensaje se confirma (no vuelve a la cola)
    expect(response.batchItemFailures).toEqual([]);
  });

  it('processes two different eventIds independently', async () => {
    // GIVEN dos eventos con eventId distinto
    const effect = vi.fn().mockResolvedValue(undefined);
    const handler = consumerWith(async () => {
      await effect();
    });
    const first = buildRecord(buildEnvelope({ eventId: '00000000-0000-7000-8000-00000000000a' }), {
      messageId: 'm-1',
    });
    const second = buildRecord(buildEnvelope({ eventId: '00000000-0000-7000-8000-00000000000b' }), {
      messageId: 'm-2',
    });

    // WHEN llegan en el mismo lote
    await handler(buildSqsEvent(first, second));

    // THEN cada uno produce su efecto
    expect(effect).toHaveBeenCalledTimes(2);
  });

  it('treats a handler that returns nothing as an acknowledgement', async () => {
    // GIVEN un handler que no devuelve resultado
    const handler = consumerWith(async () => undefined);

    // WHEN procesa un evento
    const response = await handler(buildSqsEvent(buildRecord(buildEnvelope())));

    // THEN no hay fallos de lote
    expect(response.batchItemFailures).toEqual([]);
  });

  it('releases the claim and reports the message when the effect throws, so the redelivery runs again', async () => {
    // GIVEN un efecto que falla en la primera entrega y funciona en la segunda
    const effect = vi.fn().mockRejectedValueOnce(new Error('dynamo down')).mockResolvedValue(undefined);
    const handler = consumerWith(async () => {
      await effect();
      return ack;
    });
    const event = buildSqsEvent(buildRecord(buildEnvelope(), { messageId: 'm-1' }));

    // WHEN se entrega dos veces
    const first = await handler(event);
    await handler(event);

    // THEN la primera se reporta como fallo y la reentrega vuelve a ejecutar el efecto
    expect({ failures: first.batchItemFailures, calls: effect.mock.calls.length }).toEqual({
      failures: [{ itemIdentifier: 'm-1' }],
      calls: 2,
    });
  });

  it('requeues with a visibility timeout when the handler asks for a retry', async () => {
    // GIVEN un handler que pide reintentar en 1500 ms
    const handler = consumerWith(async () => retryIn(1500, 'insufficient_stock'));

    // WHEN procesa el evento
    await handler(buildSqsEvent(buildRecord(buildEnvelope(), { messageId: 'm-1' })));

    // THEN se programa el backoff en segundos enteros sobre el receiptHandle
    expect(scheduler.scheduled).toEqual([{ receiptHandle: 'receipt-m-1', delaySeconds: 2 }]);
  });

  it('reports a retried message as a batch failure so SQS redelivers it instead of dropping it', async () => {
    // GIVEN un handler que pide reintentar
    const handler = consumerWith(async () => retryIn(1000, 'market_shortfall_pending'));

    // WHEN procesa el evento
    const response = await handler(
      buildSqsEvent(buildRecord(buildEnvelope(), { messageId: 'm-1' })),
    );

    // THEN el mensaje vuelve a la cola
    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'm-1' }]);
  });

  it('releases the claim on retry so the redelivery is not mistaken for a duplicate', async () => {
    // GIVEN un reintento seguido de una reentrega que ya funciona
    const outcomes: ConsumerOutcome[] = [retryIn(1000, 'wait'), ack];
    const effect = vi.fn();
    const handler = consumerWith(async () => {
      effect();
      return outcomes.shift() ?? ack;
    });
    const event = buildSqsEvent(buildRecord(buildEnvelope()));

    // WHEN se entrega dos veces
    await handler(event);
    await handler(event);

    // THEN el handler se ejecutó en ambas entregas
    expect(effect).toHaveBeenCalledTimes(2);
  });

  it('survives a failing retry scheduler and still reports the message', async () => {
    // GIVEN un scheduler que lanza al cambiar la visibilidad
    const failingScheduler = {
      scheduleRetry: vi.fn().mockRejectedValue(new Error('sqs throttled')),
    };
    const handler = createSqsConsumer({
      idempotency,
      retryScheduler: failingScheduler,
      logger: silentLogger,
      handle: async () => retryIn(1000, 'wait'),
    });

    // WHEN procesa el evento
    const response = await handler(
      buildSqsEvent(buildRecord(buildEnvelope(), { messageId: 'm-1' })),
    );

    // THEN no explota y el mensaje se reporta igualmente
    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'm-1' }]);
  });

  it('reports a poison message without invoking the handler', async () => {
    // GIVEN un cuerpo que no es un sobre válido
    const handle = vi.fn();
    const handler = consumerWith(handle);

    // WHEN llega a la cola
    const response = await handler(
      buildSqsEvent(buildRecord('{"not":"an envelope"}', { messageId: 'poison' })),
    );

    // THEN se reporta como fallo (acabará en la DLQ) y nunca se ejecuta el efecto
    expect({ failures: response.batchItemFailures, calls: handle.mock.calls.length }).toEqual({
      failures: [{ itemIdentifier: 'poison' }],
      calls: 0,
    });
  });

  it('reports a body that is not JSON as a batch failure', async () => {
    // GIVEN un cuerpo que ni siquiera es JSON
    const handler = consumerWith(async () => ack);

    // WHEN llega a la cola
    const response = await handler(buildSqsEvent(buildRecord('<<<', { messageId: 'garbage' })));

    // THEN se reporta como fallo
    expect(response.batchItemFailures).toEqual([{ itemIdentifier: 'garbage' }]);
  });

  it('keeps processing the rest of the batch after one message fails', async () => {
    // GIVEN un lote con un mensaje envenenado seguido de uno válido
    const effect = vi.fn();
    const handler = consumerWith(async () => {
      effect();
      return ack;
    });
    const poison = buildRecord('<<<', { messageId: 'bad' });
    const good = buildRecord(buildEnvelope(), { messageId: 'good' });

    // WHEN se procesa el lote
    await handler(buildSqsEvent(poison, good));

    // THEN el mensaje sano sí se procesó
    expect(effect).toHaveBeenCalledTimes(1);
  });
});

describe('readAttempt', () => {
  it('starts at one on the first delivery', () => {
    // GIVEN una primera entrega sin atributo acumulado
    const record = buildRecord({}, { receiveCount: 1 });

    // WHEN se lee el intento
    const attempt = readAttempt(record);

    // THEN es el intento 1
    expect(attempt).toBe(1);
  });

  it('adds the carried attempts of previous republications to the receive count', () => {
    // GIVEN un mensaje republicado tras 2 intentos y recibido por 2.ª vez
    const record = buildRecord({}, { receiveCount: 2, carriedAttempt: 2 });

    // WHEN se lee el intento
    const attempt = readAttempt(record);

    // THEN acumula ambos contadores
    expect(attempt).toBe(4);
  });

  it('ignores a corrupt attempt attribute', () => {
    // GIVEN un atributo con basura
    const record = buildRecord({}, { receiveCount: 1 });
    (record.messageAttributes as Record<string, unknown>)['attempt'] = {
      stringValue: 'abc',
      dataType: 'String',
    };

    // WHEN se lee el intento
    const attempt = readAttempt(record);

    // THEN cuenta solo las recepciones
    expect(attempt).toBe(1);
  });
});

describe('attemptAttributes', () => {
  it('serialises the attempt as a string transport attribute', () => {
    // GIVEN el intento 3
    // WHEN se serializa
    const attributes = attemptAttributes(3);

    // THEN viaja como texto
    expect(attributes).toEqual({ attempt: '3' });
  });
});
