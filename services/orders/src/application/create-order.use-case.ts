import type { OrderResponse } from '@restaurant/contracts';
import {
  createEvent,
  type Clock,
  type EventBus,
  type IdGenerator,
  type IdempotencyStore,
  type Logger,
} from '@restaurant/platform';
import { MissingIdempotencyKeyError, OrderInProgressError } from '../domain/errors.js';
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

/** Lecturas antes de rendirse: el GSI de deduplicación es de consistencia eventual. */
const DEDUPE_READ_ATTEMPTS = 3;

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
      // CRITERIO-1.3 — otra petición ganó la clave. Esta NO debe crear nada.
      //
      // El pedido de la ganadora puede no ser visible todavía: `findByIdempotencyKey`
      // va por un GSI, que es de consistencia eventual, y la ganadora quizá aún no haya
      // escrito. Se reintenta la lectura unas pocas veces antes de rendirse.
      const existingId = claim.value;
      for (let read = 1; read <= DEDUPE_READ_ATTEMPTS; read += 1) {
        const existing = existingId ? await this.orders.findById(existingId) : null;
        const fallback = existing ?? (await this.orders.findByIdempotencyKey(idempotencyKey));
        if (fallback) {
          this.logger.info('order_deduplicated', { orderId: fallback.orderId, idempotencyKey });
          return { order: Order.restore(fallback).toResponse(), created: false };
        }
      }

      // Jamás liberar una clave ajena ni seguir adelante: eso creaba un pedido
      // DUPLICADO, justo bajo la concurrencia que la idempotencia dice proteger.
      // Se responde 409 y el cliente reintenta; la ganadora ya estará visible.
      this.logger.warn('order_claim_held_by_other_request', { idempotencyKey });
      throw new OrderInProgressError(idempotencyKey);
    }

    // `create` y `publish` no pueden ser una sola transacción: son dos sistemas
    // distintos. Si el publish falla, el pedido quedaría persistido sin que nadie lo
    // vaya a cocinar jamás, y como además liberamos la clave, el reintento del gerente
    // crearía un pedido NUEVO: un duplicado sobre un fantasma. Por eso compensamos.
    let persisted = false;
    try {
      await this.orders.create(order.toSnapshot());
      persisted = true;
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
      if (persisted) {
        // Best-effort: si la compensación falla, se registra pero NO se enmascara el
        // error original, que es el que el gerente necesita ver.
        try {
          await this.orders.delete(orderId);
        } catch (compensationError) {
          this.logger.error('order_compensation_failed', {
            orderId,
            idempotencyKey,
            reason:
              compensationError instanceof Error
                ? compensationError.message
                : String(compensationError),
          });
        }
      }
      await this.idempotency.release(claimKey(idempotencyKey));
      throw error;
    }

    this.logger.info('order_placed', { orderId, quantity: order.quantity });
    return { order: order.toResponse(), created: true };
  }
}
