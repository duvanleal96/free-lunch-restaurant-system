import {
  IngredientsReservedSchema,
  IngredientsShortageSchema,
  OrderPlacedSchema,
} from '@restaurant/contracts';
import { ack, createSqsConsumer, type ConsumerOutcome } from '@restaurant/platform';
import { getContainer } from '../composition.js';

// Composition root fuera del handler: se reutiliza en invocaciones calientes.
const container = getContainer();

/**
 * Único consumer del servicio `kitchen`. Enruta por `eventType`:
 *
 *   OrderPlaced          → crea los N platos y pide ingredientes
 *   IngredientsReserved  → PREPARING → DELIVERED → DishDelivered
 *   IngredientsShortage  → PURCHASING (solo visibilidad para el gerente)
 */
export const handler = createSqsConsumer({
  idempotency: container.idempotency,
  retryScheduler: container.retryScheduler,
  logger: container.logger,
  handle: async ({ envelope, logger }): Promise<ConsumerOutcome> => {
    switch (envelope.eventType) {
      case 'OrderPlaced': {
        const payload = OrderPlacedSchema.parse(envelope.payload);
        await container.createDishes.execute({
          orderId: payload.orderId,
          quantity: payload.quantity,
          requestedAt: payload.requestedAt,
          causationId: envelope.eventId,
        });
        return ack;
      }
      case 'IngredientsReserved': {
        const payload = IngredientsReservedSchema.parse(envelope.payload);
        await container.deliverDish.execute({
          dishId: payload.dishId,
          orderId: payload.orderId,
          causationId: envelope.eventId,
        });
        return ack;
      }
      case 'IngredientsShortage': {
        const payload = IngredientsShortageSchema.parse(envelope.payload);
        await container.markPurchasing.execute(payload.dishId);
        return ack;
      }
      default:
        logger.warn('event_type_ignored', { eventType: envelope.eventType });
        return ack;
    }
  },
});
