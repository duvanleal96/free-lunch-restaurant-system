import type { Clock, Logger } from '@restaurant/platform';
import { deriveOrderStatus } from '../domain/order.entity.js';
import type { DishOutcome, OrderRepository } from '../domain/ports/order-repository.port.js';

/**
 * Consumer de `DishDelivered` / `DishFailed` (CRITERIO-2.1).
 *
 * El contador se incrementa con `ADD` atómico: 50 platos entregados en paralelo
 * producen exactamente 50 incrementos, sin read-modify-write y sin locks.
 * El estado del pedido se deriva del snapshot que devuelve esa misma escritura.
 */
export class RecordDishOutcomeUseCase {
  public constructor(
    private readonly orders: OrderRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(orderId: string, outcome: DishOutcome): Promise<void> {
    const now = this.clock.nowIso();
    const updated = await this.orders.incrementOutcome(orderId, outcome, now);
    if (!updated) {
      // El pedido no existe: no hay nada que contar y reintentar no lo arreglaría.
      this.logger.warn('order_not_found_for_outcome', { orderId, outcome });
      return;
    }

    const status = deriveOrderStatus(
      updated.quantity,
      updated.deliveredCount,
      updated.failedCount,
    );
    if (status !== updated.status) {
      await this.orders.updateStatus(orderId, status, now);
      this.logger.info('order_status_changed', { orderId, status });
    }
  }
}
