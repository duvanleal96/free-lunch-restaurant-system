import type { DishCreated } from '@restaurant/contracts';
import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type Logger,
  type OutboundEvent,
} from '@restaurant/platform';
import { InsufficientStockError, ReservationAlreadyExistsError } from '../domain/errors.js';
import type { InventoryRepository } from '../domain/ports/inventory-repository.port.js';

export type ReserveOutcome =
  | { readonly kind: 'reserved' }
  | { readonly kind: 'shortage'; readonly missingCount: number };

export interface ReserveInput {
  readonly dish: DishCreated;
  readonly causationId: string;
  readonly attempt: number;
}

/**
 * El corazón del sistema (RN-12, CRITERIO-2.5, CRITERIO-2.6).
 *
 * La reserva de los N ingredientes es una sola `TransactWriteItems`. Dos consecuencias
 * que no se consiguen con N `UpdateItem` sueltos:
 *
 *   · el inventario nunca queda negativo ni a medio descontar bajo concurrencia;
 *   · no existe el deadlock de "un plato retiene `meat` mientras espera `cheese`".
 *
 * Cuando falta stock se publica un `IngredientsShortage` **por ingrediente**, con
 * `MessageGroupId = ingredient`: eso es lo que le da a `market` el single-flight
 * contra la plaza (CRITERIO-2.7).
 */
/**
 * Ventana de deduplicación de faltantes, en milisegundos.
 *
 * Acota la cola de compras a ~1 mensaje por ingrediente cada 2 s (máx. 5/s con los 10
 * ingredientes) en lugar de crecer sin límite con cada reintento.
 */
const SHORTAGE_DEDUPE_WINDOW_MS = 2000;

export class ReserveIngredientsUseCase {
  public constructor(
    private readonly inventory: InventoryRepository,
    private readonly bus: EventBus,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  public async execute(input: ReserveInput): Promise<ReserveOutcome> {
    const { dish } = input;
    const reservedAt = this.clock.nowIso();

    try {
      await this.inventory.reserve({
        dishId: dish.dishId,
        orderId: dish.orderId,
        items: dish.ingredients,
        reservedAt,
      });
    } catch (error) {
      if (error instanceof ReservationAlreadyExistsError) {
        // Reentrega de un `DishCreated` ya procesado: el efecto ya ocurrió.
        this.logger.info('reservation_replayed', { dishId: dish.dishId });
        await this.publishReserved(dish, reservedAt, input.causationId);
        return { kind: 'reserved' };
      }
      if (error instanceof InsufficientStockError) {
        await this.publishShortages(dish, error, input);
        return { kind: 'shortage', missingCount: error.missing.length };
      }
      throw error;
    }

    await this.publishReserved(dish, reservedAt, input.causationId);
    this.logger.info('ingredients_reserved', {
      dishId: dish.dishId,
      ingredients: dish.ingredients.length,
    });
    return { kind: 'reserved' };
  }

  private async publishReserved(
    dish: DishCreated,
    reservedAt: string,
    causationId: string,
  ): Promise<void> {
    await this.bus.publish({
      envelope: createEvent(
        'IngredientsReserved',
        { dishId: dish.dishId, orderId: dish.orderId, reservedAt },
        { correlationId: dish.orderId, causationId },
        { clock: this.clock, ids: this.ids },
      ),
      groupId: dish.dishId,
    });
  }

  private async publishShortages(
    dish: DishCreated,
    error: InsufficientStockError,
    input: ReserveInput,
  ): Promise<void> {
    const messages: OutboundEvent[] = error.missing.map((item) => ({
      envelope: createEvent(
        'IngredientsShortage',
        {
          dishId: dish.dishId,
          orderId: dish.orderId,
          missing: [item],
          attempt: input.attempt,
        },
        { correlationId: dish.orderId, causationId: input.causationId },
        { clock: this.clock, ids: this.ids },
      ),
      // Un evento por ingrediente: el grupo FIFO es el ingrediente, no el plato.
      groupId: item.ingredient,
      // Deduplicación por ingrediente, PLATO y ventana de tiempo.
      //
      // Acota la amplificación —cada reintento de cada plato publicaba un faltante
      // nuevo, y con 100 platos la cola llegó a 3.243 mensajes— sin perder la necesidad
      // de ningún plato.
      //
      // El `dishId` es imprescindible y se aprendió desplegando: una primera versión
      // deduplicaba solo por ingrediente y ventana, y SQS descartaba EN SILENCIO los
      // faltantes de platos distintos durante los 5 minutos de su ventana de
      // deduplicación. En AWS un plato se quedó esperando indefinidamente: el warehouse
      // reintentaba (intento 17) pero el market no recibía ni una invocación.
      //
      // El thundering herd no lo evita esta deduplicación, sino el single-flight del
      // market: `MessageGroupId = ingredient` deja una sola compra en vuelo por
      // ingrediente, y antes de comprar relee el stock (CRITERIO-2.7).
      dedupeId: `shortage#${item.ingredient}#${dish.dishId}#${Math.floor(
        this.clock.now().getTime() / SHORTAGE_DEDUPE_WINDOW_MS,
      )}`,
    }));

    await this.bus.publishAll(messages);
    this.logger.info('ingredients_shortage', {
      dishId: dish.dishId,
      missing: error.missing,
      attempt: input.attempt,
    });
  }
}
