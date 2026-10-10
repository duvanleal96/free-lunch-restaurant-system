import type { Clock, Logger } from '@restaurant/platform';
import type { InventoryRepository } from '../domain/ports/inventory-repository.port.js';

/**
 * Compensación de la saga (ADR-0005, RN-05).
 *
 * Reserva y consumo son la misma escritura, así que un plato que fracasa de forma
 * definitiva tiene que devolver lo que ya había descontado. Si no llegó a reservar,
 * no hay registro de reserva y no se devuelve nada: la operación es idempotente.
 */
export class CompensateDishUseCase {
  public constructor(
    private readonly inventory: InventoryRepository,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(dishId: string, reason: string): Promise<void> {
    const returned = await this.inventory.compensate(dishId, this.clock.nowIso());
    if (returned.length === 0) {
      this.logger.info('compensation_not_needed', { dishId, reason });
      return;
    }
    this.logger.info('inventory_compensated', { dishId, reason, returned });
  }
}
