import { IngredientsShortageSchema } from '@restaurant/contracts';
import {
  ack,
  attemptAttributes,
  computeBackoffDelayMs,
  createSqsConsumer,
  retryIn,
  type ConsumerOutcome,
} from '@restaurant/platform';
import { getContainer } from '../composition.js';

const container = getContainer();

/**
 * Consumer de `IngredientsShortage` (CRITERIO-2.3, 2.4, 2.7).
 *
 * La cola es FIFO con `MessageGroupId = ingredient`, así que SQS entrega **un mensaje
 * en vuelo por ingrediente**: 50 faltantes de tomate no producen 50 llamadas paralelas
 * a la plaza. Eso es el single-flight; releer el stock antes de comprar es lo que además
 * evita comprar de más.
 */
export const handler = createSqsConsumer({
  idempotency: container.idempotency,
  retryScheduler: container.retryScheduler,
  logger: container.logger,
  handle: async ({ envelope, attempt, logger }): Promise<ConsumerOutcome> => {
    if (envelope.eventType !== 'IngredientsShortage') {
      logger.warn('event_type_ignored', { eventType: envelope.eventType });
      return ack;
    }

    const payload = IngredientsShortageSchema.parse(envelope.payload);
    let needsRetry = false;

    for (const missing of payload.missing) {
      const outcome = await container.purchaseShortfall.execute({
        dishId: payload.dishId,
        orderId: payload.orderId,
        ingredient: missing.ingredient,
        // El caso de uso calcula él mismo el faltante releyendo el stock (CRITERIO-2.7),
        // así que necesita el TOTAL requerido, no el faltante ya calculado por la bodega.
        needed: missing.required,
        attempt: Math.max(1, attempt),
        causationId: envelope.eventId,
      });

      // `not_available` y `upstream_error` reintentan; `purchased` y `already_covered`
      // cierran el mensaje. Un plato NUNCA se marca como FAILED desde aquí (RN-08).
      if (outcome.kind !== 'purchased' && outcome.kind !== 'already_covered') {
        needsRetry = true;
      }
    }

    if (!needsRetry) return ack;

    const delayMs = computeBackoffDelayMs(attempt, container.random);
    if (attempt >= container.env.REQUEUE_AFTER_ATTEMPTS) {
      // Republicar reinicia `ApproximateReceiveCount`: la espera puede ser tan larga
      // como haga falta sin que el mensaje acabe en la DLQ (RN-08, RN-11).
      await container.bus.publish({
        envelope: {
          ...envelope,
          eventId: container.ids.next(),
          payload: { ...payload, attempt: attempt + 1 },
        },
        groupId: payload.missing[0]?.ingredient ?? payload.dishId,
        attributes: attemptAttributes(attempt),
      });
      logger.info('shortage_republished', { dishId: payload.dishId, attempt });
      return ack;
    }
    return retryIn(delayMs, 'market_shortfall_pending');
  },
});
