import type { SQSBatchResponse, SQSEvent } from 'aws-lambda';
import { handler as consumer } from './infrastructure/events/warehouse.consumer.js';
import { handler as seed } from './infrastructure/handlers/seed.handler.js';

interface SeedInvocation {
  readonly action: 'seed';
}

const isSqsEvent = (event: unknown): event is SQSEvent => {
  if (typeof event !== 'object' || event === null) return false;
  const records = (event as { Records?: unknown }).Records;
  return (
    Array.isArray(records) &&
    records.length > 0 &&
    records.every(
      (record) => (record as { eventSource?: string } | null)?.eventSource === 'aws:sqs',
    )
  );
};

/**
 * Entrypoint único del servicio (`index.handler`).
 *
 * Atiende la cola `ingredient-reservation` y, cuando se le invoca con
 * `{ "action": "seed" }`, ejecuta la semilla idempotente de RN-01.
 */
export const handler = async (
  event: SQSEvent | SeedInvocation,
): Promise<SQSBatchResponse | { created: number; total: number }> =>
  isSqsEvent(event) ? consumer(event) : seed();
