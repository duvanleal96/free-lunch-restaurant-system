import type { SQSBatchResponse, SQSEvent, SQSRecord } from 'aws-lambda';
import type { EventEnvelope } from '@restaurant/contracts';
import { parseEnvelope } from '../../domain/event-factory.js';
import type { IdempotencyStore } from '../../domain/idempotency-store.port.js';
import type { Logger } from '../../domain/logger.port.js';
import type { RetryScheduler } from '../../domain/retry-scheduler.port.js';
import { toVisibilitySeconds } from '../../domain/retry-policy.js';

/** Atributo de transporte con los intentos acumulados entre republicaciones. */
export const ATTEMPT_ATTRIBUTE = 'attempt';

export interface ConsumerContext {
  readonly envelope: EventEnvelope<unknown>;
  readonly record: SQSRecord;
  /** Intentos acumulados de ESTE evento, contando republicaciones. Empieza en 1. */
  readonly attempt: number;
  readonly logger: Logger;
}

export type ConsumerOutcome =
  | { readonly kind: 'ack' }
  /** Devuelve el mensaje a la cola tras `delayMs` (no a la DLQ): fallo transitorio o de negocio. */
  | { readonly kind: 'retry'; readonly delayMs: number; readonly reason: string };

export const ack: ConsumerOutcome = { kind: 'ack' };
export const retryIn = (delayMs: number, reason: string): ConsumerOutcome => ({
  kind: 'retry',
  delayMs,
  reason,
});

export interface SqsConsumerOptions {
  readonly idempotency: IdempotencyStore;
  readonly retryScheduler: RetryScheduler;
  readonly logger: Logger;
  readonly handle: (context: ConsumerContext) => Promise<ConsumerOutcome | void>;
}

export const readAttempt = (record: SQSRecord): number => {
  const carried = Number(
    record.messageAttributes?.[ATTEMPT_ATTRIBUTE]?.stringValue ?? '0',
  );
  const receives = Number(record.attributes?.ApproximateReceiveCount ?? '1');
  const base = Number.isFinite(carried) ? carried : 0;
  const received = Number.isFinite(receives) && receives > 0 ? receives : 1;
  return base + received;
};

export const attemptAttributes = (attempt: number): Record<string, string> => ({
  [ATTEMPT_ATTRIBUTE]: String(attempt),
});

/**
 * Runner común de todos los consumers de eventos.
 *
 * Hace tres cosas que ningún caso de uso debería repetir:
 *   1. valida el sobre contra su contrato Zod,
 *   2. reclama la clave de idempotencia ANTES del efecto y la libera si el efecto falla
 *      (RN-13, nota 6 de la spec),
 *   3. traduce el resultado a `batchItemFailures` para que SQS reentregue solo lo que
 *      hay que reentregar, con el backoff pedido vía visibility timeout.
 */
export const createSqsConsumer =
  (options: SqsConsumerOptions) =>
  async (event: SQSEvent): Promise<SQSBatchResponse> => {
    const batchItemFailures: Array<{ itemIdentifier: string }> = [];

    for (const record of event.Records) {
      const fail = (): void => {
        batchItemFailures.push({ itemIdentifier: record.messageId });
      };

      let envelope: EventEnvelope<unknown>;
      try {
        envelope = parseEnvelope(JSON.parse(record.body));
      } catch (error) {
        // Mensaje envenenado: no se puede procesar ni ahora ni nunca. Se deja fallar
        // para que SQS lo lleve a la DLQ — nada se pierde en silencio (ADR-0005).
        options.logger.error('event_envelope_invalid', {
          messageId: record.messageId,
          error: error instanceof Error ? error.message : String(error),
        });
        fail();
        continue;
      }

      const logger = options.logger.child({
        eventId: envelope.eventId,
        eventType: envelope.eventType,
        correlationId: envelope.correlationId,
        causationId: envelope.causationId,
      });

      const claim = await options.idempotency.claim(envelope.eventId);
      if (!claim.claimed) {
        logger.info('event_duplicate_skipped');
        continue;
      }

      try {
        const outcome =
          (await options.handle({
            envelope,
            record,
            attempt: readAttempt(record),
            logger,
          })) ?? ack;

        if (outcome.kind === 'retry') {
          await options.idempotency.release(envelope.eventId);
          const seconds = toVisibilitySeconds(outcome.delayMs);
          logger.info('event_requeued', { reason: outcome.reason, delaySeconds: seconds });
          try {
            await options.retryScheduler.scheduleRetry(record.receiptHandle, seconds);
          } catch (error) {
            logger.warn('visibility_change_failed', {
              error: error instanceof Error ? error.message : String(error),
            });
          }
          fail();
        }
      } catch (error) {
        await options.idempotency.release(envelope.eventId);
        logger.error('event_handler_failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        fail();
      }
    }

    return { batchItemFailures };
  };
