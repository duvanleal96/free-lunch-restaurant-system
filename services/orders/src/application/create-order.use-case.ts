import type { OrderResponse } from '@restaurant/contracts';
import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type IdempotencyStore,
  type Logger,
} from '@restaurant/platform';
import { MissingIdempotencyKeyError } from '../domain/errors.js';
import { Order } from '../domain/order.entity.js';
import type { OrderRepository } from '../domain/ports/order-repository.port.js';

export interface CreateOrderInput {
  readonly quantity: unknown;
  readonly idempotencyKey: string | undefined;
}

export interface CreateOrderResult {
  readonly order: OrderResponse;
  /** `false` ⇒ el `Idempotency-Key` ya existía: el handler responde 200 en vez de 202. */
  readonly created: boolean;
}

const claimKey = (idempotencyKey: string): string => `order-request#${idempotencyKey}`;

/**
 * HU-01 — crea el pedido y publica `OrderPlaced`. El gerente no espera a la cocina.
 *
 * La deduplicación del doble clic (CRITERIO-1.3) no se resuelve con un `SELECT` previo
 * (sería una race condition entre dos clics simultáneos) sino reclamando la clave en el
 * `IdempotencyStore` con una escritura condicional: solo una de las dos peticiones gana.
 */
export class CreateOrderUseCase {
  public constructor(
    private readonly orders: OrderRepository,
    private readonly idempotency: IdempotencyStore,
    private readonly bus: EventBus,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly logger: Logger,
  ) {}

  public async execute(input: CreateOrderInput): Promise<CreateOrderResult> {
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) throw new MissingIdempotencyKeyError();

    // Validar ANTES de reclamar la clave: una cantidad inválida no debe quemar la clave
    // ni dejar rastro (CRITERIO-1.2: "no se crea ninguna orden ni se publica evento").
    const orderId = this.ids.next();
    const now = this.clock.nowIso();
    const order = Order.place({ orderId, quantity: input.quantity, idempotencyKey, now });

    const claim = await this.idempotency.claim(claimKey(idempotencyKey), orderId);
    if (!claim.claimed) {
      const existingId = claim.value;
      const existing = existingId ? await this.orders.findById(existingId) : null;
      const fallback = existing ?? (await this.orders.findByIdempotencyKey(idempotencyKey));
      if (fallback) {
        this.logger.info('order_deduplicated', { orderId: fallback.orderId, idempotencyKey });
        return { order: Order.restore(fallback).toResponse(), created: false };
      }
      // La clave está reclamada pero el pedido aún no es visible: que el cliente reintente.
      await this.idempotency.release(claimKey(idempotencyKey));
    }

    try {
      await this.orders.create(order.toSnapshot());
      await this.bus.publish({
        envelope: createEvent(
          'OrderPlaced',
          { orderId, quantity: order.quantity, requestedAt: now },
          { correlationId: orderId },
          { clock: this.clock, ids: this.ids },
        ),
        groupId: orderId,
      });
    } catch (error) {
      await this.idempotency.release(claimKey(idempotencyKey));
      throw error;
    }

    this.logger.info('order_placed', { orderId, quantity: order.quantity });
    return { order: order.toResponse(), created: true };
  }
}
