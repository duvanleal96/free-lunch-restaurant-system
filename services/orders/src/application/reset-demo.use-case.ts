import { INITIAL_STOCK_PER_INGREDIENT } from '@restaurant/contracts';
import type { Clock, Logger } from '@restaurant/platform';
import type { OrderRepository } from '../domain/ports/order-repository.port.js';
import type { DemoResetGateway } from '../domain/ports/read-models.port.js';

const PURGE_LIMIT = 2000;

/**
 * `POST /api/v1/admin/reset` — afordancia de demo, no parte del flujo de negocio.
 *
 * Devuelve el inventario a 5 unidades por ingrediente (RN-01) y borra los pedidos
 * anteriores. `dishes` y `purchases` pertenecen a otros servicios y se conservan como
 * historial: `orders` no tiene permiso de escritura sobre ellos, y eso es deliberado.
 */
export class ResetDemoUseCase {
  public constructor(
    private readonly orders: OrderRepository,
    private readonly gateway: DemoResetGateway,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  public async execute(): Promise<{ reset: true; resetAt: string }> {
    const resetAt = this.clock.nowIso();
    const deletedOrders = await this.orders.deleteAll(PURGE_LIMIT);
    await this.gateway.reseedInventory(INITIAL_STOCK_PER_INGREDIENT, resetAt);
    this.logger.info('demo_reset', { deletedOrders });
    return { reset: true, resetAt };
  }
}
