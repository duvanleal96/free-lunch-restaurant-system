import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type Logger,
} from '@restaurant/platform';
import { RESERVABLE_STATUSES } from '../domain/dish.entity.js';
import type { DishRepository } from '../domain/ports/dish-repository.port.js';

export interface DeliverDishInput {
  readonly dishId: string;
  readonly orderId: string;
  readonly causationId: string;
}

/**
 * Consumer de `IngredientsReserved` — RN-04: el plato se entrega solo cuando la bodega
 * confirmó TODOS sus ingredientes en una única transacción.
 *
 * Las dos transiciones van guardadas por `ConditionExpression`: si el evento se reentrega,
 * la segunda vez no encuentra el plato en el estado esperado y no se publica otro
 * `DishDelivered` (CRITERIO-2.8).
 */
export class DeliverDishUseCase {
  public constructor(
    private readonly dishes: DishRepository,
    private readonly bus: EventBus,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  public async execute(input: DeliverDishInput): Promise<boolean> {
    const preparing = await this.dishes.transition(
      input.dishId,
      RESERVABLE_STATUSES,
      'PREPARING',
      {},
      this.clock.nowIso(),
    );
    if (!preparing) {
      this.logger.info('dish_already_past_preparing', { dishId: input.dishId });
      return false;
    }

    const deliveredAt = this.clock.nowIso();
    const delivered = await this.dishes.transition(
      input.dishId,
      ['PREPARING'],
      'DELIVERED',
      { deliveredAt },
      deliveredAt,
    );
    if (!delivered) {
      this.logger.warn('dish_delivery_race', { dishId: input.dishId });
      return false;
    }

    await this.bus.publish({
      envelope: createEvent(
        'DishDelivered',
        {
          dishId: delivered.dishId,
          orderId: delivered.orderId,
          recipeId: delivered.recipeId,
          deliveredAt,
        },
        { correlationId: input.orderId, causationId: input.causationId },
        { clock: this.clock, ids: this.ids },
      ),
      // `orderId`: los contadores de un mismo pedido se serializan entre sí (ADR-0002).
      // El grupo es el PLATO, no el pedido.
      //
      // Con `orderId` los 100 platos de un mismo pedido caían en un único grupo FIFO, y
      // SQS entrega un mensaje en vuelo por grupo: los 100 incrementos se serializaban
      // y el tablero se quedaba clavado minutos con los platos ya entregados.
      //
      // Serializar aquí nunca hizo falta: el contador es un `ADD` atómico de DynamoDB.
      // Es el principio del ADR-0002 — la correctitud vive en la escritura condicional,
      // no en el orden del broker.
      groupId: input.dishId,
    });

    this.logger.info('dish_delivered', { dishId: input.dishId, orderId: input.orderId });
    return true;
  }
}
