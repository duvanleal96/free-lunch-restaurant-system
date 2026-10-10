import type { OrderStatus } from '@restaurant/contracts';
import type { Logger } from '@restaurant/platform';
import type { OrderSnapshot } from '../src/domain/order.entity.js';
import type {
  DishOutcome,
  OrderPage,
  OrderRepository,
} from '../src/domain/ports/order-repository.port.js';

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

export const orderSnapshot = (overrides: Partial<OrderSnapshot> = {}): OrderSnapshot => ({
  orderId: 'order-1',
  quantity: 10,
  status: 'PENDING',
  deliveredCount: 0,
  failedCount: 0,
  idempotencyKey: 'key-1',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

/**
 * Repositorio de pedidos en memoria. `incrementOutcome` replica el `ADD` atómico de
 * DynamoDB: lee y escribe sin ceder el control, así que dos entregas simultáneas suman.
 */
export class InMemoryOrderRepository implements OrderRepository {
  public readonly orders = new Map<string, OrderSnapshot>();

  public async create(order: OrderSnapshot): Promise<void> {
    if (this.orders.has(order.orderId)) throw new Error('ConditionalCheckFailed: order exists');
    this.orders.set(order.orderId, order);
  }

  public async findById(orderId: string): Promise<OrderSnapshot | null> {
    return this.orders.get(orderId) ?? null;
  }

  public async findByIdempotencyKey(idempotencyKey: string): Promise<OrderSnapshot | null> {
    return [...this.orders.values()].find((o) => o.idempotencyKey === idempotencyKey) ?? null;
  }

  public async listRecent(limit: number, _cursor: string | null): Promise<OrderPage> {
    const items = [...this.orders.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
    return { items, nextCursor: null };
  }

  public async listByStatus(status: OrderStatus, limit: number): Promise<readonly OrderSnapshot[]> {
    return [...this.orders.values()]
      .filter((o) => o.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  public async incrementOutcome(
    orderId: string,
    outcome: DishOutcome,
    now: string,
  ): Promise<OrderSnapshot | null> {
    const current = this.orders.get(orderId);
    if (!current) return null;
    const next: OrderSnapshot = {
      ...current,
      deliveredCount: current.deliveredCount + (outcome === 'delivered' ? 1 : 0),
      failedCount: current.failedCount + (outcome === 'failed' ? 1 : 0),
      updatedAt: now,
    };
    this.orders.set(orderId, next);
    return next;
  }

  public async updateStatus(orderId: string, status: OrderStatus, now: string): Promise<void> {
    const current = this.orders.get(orderId);
    if (current) this.orders.set(orderId, { ...current, status, updatedAt: now });
  }

  public async delete(orderId: string): Promise<void> {
    this.orders.delete(orderId);
  }

  public async deleteAll(_limit: number): Promise<number> {
    const count = this.orders.size;
    this.orders.clear();
    return count;
  }
}
