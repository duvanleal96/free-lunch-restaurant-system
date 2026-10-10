import { DishDeliveredSchema, DishFailedSchema } from '@restaurant/contracts';
import { ack, createSqsConsumer, type ConsumerOutcome } from '@restaurant/platform';
import { getContainer } from '../composition.js';

const container = getContainer();

/**
 * Consumer de `DishDelivered` / `DishFailed` (CRITERIO-2.1).
 *
 * `MessageGroupId = orderId`: los incrementos de un mismo pedido se serializan entre sí,
 * pero pedidos distintos avanzan en paralelo. La corrección del contador, de todos modos,
 * está en el `ADD` atómico, no en el orden (nota 1 de la spec).
 */
export const handler = createSqsConsumer({
  idempotency: container.idempotency,
  retryScheduler: container.retryScheduler,
  logger: container.logger,
  handle: async ({ envelope, logger }): Promise<ConsumerOutcome> => {
    switch (envelope.eventType) {
      case 'DishDelivered': {
        const payload = DishDeliveredSchema.parse(envelope.payload);
        await container.recordDishOutcome.execute(payload.orderId, 'delivered');
        return ack;
      }
      case 'DishFailed': {
        const payload = DishFailedSchema.parse(envelope.payload);
        await container.recordDishOutcome.execute(payload.orderId, 'failed');
        return ack;
      }
      default:
        logger.warn('event_type_ignored', { eventType: envelope.eventType });
        return ack;
    }
  },
});
