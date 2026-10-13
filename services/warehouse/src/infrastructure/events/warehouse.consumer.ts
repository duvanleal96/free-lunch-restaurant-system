import {
  DishCreatedSchema,
  DishFailedSchema,
  IngredientsPurchasedSchema,
} from '@restaurant/contracts';
import {
  ack,
  attemptAttributes,
  computeBackoffDelayMs,
  createSqsConsumer,
  retryIn,
  type ConsumerOutcome, createEvent } from '@restaurant/platform';
import { getContainer } from '../composition.js';

const container = getContainer();

/**
 * RN-01 — la semilla corre una vez por contenedor y es idempotente: la bodega existe
 * con 5 unidades por ingrediente aunque nadie haya invocado el handler de seed.
 */
let seeding: Promise<unknown> | null = null;
const ensureSeeded = async (): Promise<void> => {
  seeding ??= container.seedInventory.execute().catch((error: unknown) => {
    seeding = null;
    throw error;
  });
  await seeding;
};

/**
 * Consumer del servicio `warehouse`.
 *
 *   DishCreated          → reserva atómica → IngredientsReserved | IngredientsShortage
 *   IngredientsPurchased → ADD quantity (reposición)
 *   DishFailed           → compensación de la saga
 *
 * Cuando falta stock el mensaje NO se descarta ni se marca el plato como fallido
 * (RN-08): se devuelve a la cola con backoff exponencial + jitter para que el siguiente
 * intento encuentre lo que `market` haya repuesto (ADR-0005).
 */
import { InventoryContentionError } from '../../domain/errors.js';

/**
 * Backoff propio para los platos que esperan ingredientes.
 *
 * El `DEFAULT_BACKOFF` de la plataforma llega a 30 s entre reintentos, pensado para un
 * upstream caído. Aquí el escenario es otro: el plato espera a que `market` reponga, y
 * una compra en la plaza tarda medio segundo. Con el tope de 30 s, un pedido con varios
 * platos en espera avanzaba a razón de uno cada 80 s —medido en AWS— y la demo parecía
 * atascada aunque el sistema fuese correcto.
 *
 * Con un tope de 4 s la convergencia es ~7 veces más rápida sin castigar a la plaza: el
 * single-flight por ingrediente sigue dejando una sola compra en vuelo (CRITERIO-2.7).
 */
const SHORTAGE_RETRY_BACKOFF = {
  baseDelayMs: 300,
  maxDelayMs: 4_000,
  multiplier: 2,
  jitterRatio: 0.5,
} as const;

export const handler = createSqsConsumer({
  idempotency: container.idempotency,
  retryScheduler: container.retryScheduler,
  logger: container.logger,
  handle: async ({ envelope, attempt, logger }): Promise<ConsumerOutcome> => {
    switch (envelope.eventType) {
      case 'DishCreated': {
        await ensureSeeded();
        const dish = DishCreatedSchema.parse(envelope.payload);
        let outcome;
        try {
          outcome = await container.reserveIngredients.execute({
            dish,
            causationId: envelope.eventId,
            attempt,
          });
        } catch (error) {
          if (!(error instanceof InventoryContentionError)) throw error;
          // Contención sostenida sobre las mismas filas: es transitorio, NO es culpa del
          // plato. Republicamos con un eventId nuevo para reiniciar
          // `ApproximateReceiveCount`: así la contención jamás puede mandar un plato a la
          // DLQ. Como RN-08 impide que la falta de stock llegue ahí, este era el único
          // camino por el que un plato podía perderse de verdad.
          logger.warn('dish_reserve_contention_republished', {
            dishId: dish.dishId,
            attempt,
            attempts: error.attempts,
          });
          await container.bus.publish({
            envelope: { ...envelope, eventId: container.ids.next() },
            groupId: dish.dishId,
            attributes: attemptAttributes(attempt),
          });
          return ack;
        }
        if (outcome.kind === 'reserved') return ack;

        const limit = container.env.MAX_RESERVE_ATTEMPTS;
        if (limit > 0 && attempt >= limit) {
          // Agotados los intentos, el plato DEBE fallar explícitamente.
          //
          // Antes aquí solo había un `ack`: el mensaje se confirmaba y se descartaba,
          // pero nadie marcaba el plato ni avisaba a nadie. El plato se quedaba en
          // PURCHASING para siempre, el pedido nunca llegaba a COMPLETED y
          // `totalFailed` seguía en 0: un plato perdido en silencio, que es justo lo
          // que RN-11 prohíbe. El camino nunca se ejecutaba mientras el tope fue
          // ilimitado; ponerle un número lo destapó.
          //
          // Publicar `DishFailed` cierra el ciclo: `kitchen` marca el plato, `orders`
          // incrementa `failedCount` y la bodega compensa devolviendo lo ya reservado
          // (ADR-0005).
          logger.warn('dish_reserve_attempts_exhausted', {
            dishId: dish.dishId,
            orderId: dish.orderId,
            attempt,
            limit,
          });
          await container.bus.publish({
            envelope: createEvent(
              'DishFailed',
              {
                dishId: dish.dishId,
                orderId: dish.orderId,
                reason: `No se consiguieron los ingredientes tras ${attempt} intentos`,
              },
              { correlationId: dish.orderId, causationId: envelope.eventId },
              { clock: container.clock, ids: container.ids },
            ),
            groupId: dish.dishId,
          });
          return ack;
        }

        const delayMs = computeBackoffDelayMs(attempt, container.random, SHORTAGE_RETRY_BACKOFF);
        if (attempt >= container.env.REQUEUE_AFTER_ATTEMPTS) {
          // Republicar reinicia `ApproximateReceiveCount`: el plato puede esperar
          // indefinidamente a que la plaza reponga sin acabar en la DLQ (RN-11).
          await container.bus.publish({
            envelope: { ...envelope, eventId: container.ids.next() },
            groupId: dish.dishId,
            attributes: attemptAttributes(attempt),
          });
          logger.info('dish_created_republished', { dishId: dish.dishId, attempt });
          return ack;
        }
        return retryIn(delayMs, 'insufficient_stock');
      }

      case 'IngredientsPurchased': {
        const payload = IngredientsPurchasedSchema.parse(envelope.payload);
        await container.restockIngredient.execute(payload.ingredient, payload.quantity);
        return ack;
      }

      case 'PurchaseFailed': {
        // La cola `ingredient-reservation` también recibe `PurchaseFailed` (infra/lib).
        // No hay nada que reponer: la bodega solo necesita saberlo para la traza.
        logger.info('purchase_failed_noted', { payload: envelope.payload });
        return ack;
      }

      case 'DishFailed': {
        const payload = DishFailedSchema.parse(envelope.payload);
        await container.compensateDish.execute(payload.dishId, payload.reason);
        return ack;
      }

      default:
        logger.warn('event_type_ignored', { eventType: envelope.eventType });
        return ack;
    }
  },
});
