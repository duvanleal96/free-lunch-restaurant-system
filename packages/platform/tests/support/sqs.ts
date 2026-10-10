import type { SQSEvent, SQSRecord } from 'aws-lambda';
import type { EventEnvelope } from '@restaurant/contracts';
import type { Logger } from '../../src/domain/logger.port.js';

/** Logger mudo: los tests no deben imprimir nada (testing.md: sin `console.log` permanentes). */
export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

export interface RecordOptions {
  readonly messageId?: string;
  readonly receiveCount?: number;
  readonly carriedAttempt?: number;
}

/** Registro SQS mínimo pero con la forma real que consume `createSqsConsumer`. */
export const buildRecord = (body: unknown, options: RecordOptions = {}): SQSRecord => {
  const messageId = options.messageId ?? 'message-1';
  return {
    messageId,
    receiptHandle: `receipt-${messageId}`,
    body: typeof body === 'string' ? body : JSON.stringify(body),
    attributes: { ApproximateReceiveCount: String(options.receiveCount ?? 1) },
    messageAttributes:
      options.carriedAttempt === undefined
        ? {}
        : { attempt: { stringValue: String(options.carriedAttempt), dataType: 'Number' } },
  } as unknown as SQSRecord;
};

export const buildSqsEvent = (...records: SQSRecord[]): SQSEvent => ({ Records: records });

export const buildEnvelope = (
  overrides: Partial<EventEnvelope<unknown>> = {},
): EventEnvelope<unknown> => ({
  eventId: '00000000-0000-7000-8000-000000000001',
  eventType: 'OrderPlaced',
  version: 1,
  occurredAt: '2026-01-01T00:00:00.000Z',
  correlationId: 'order-1',
  causationId: 'order-1',
  payload: { orderId: 'order-1', quantity: 1, requestedAt: '2026-01-01T00:00:00.000Z' },
  ...overrides,
});
