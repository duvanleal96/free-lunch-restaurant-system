import type { OrderStatus } from '@restaurant/contracts';
import type { OrderSnapshot } from '../order.entity.js';

export interface OrderPage {
  readonly items: readonly OrderSnapshot[];
  readonly nextCursor: string | null;
}

export type DishOutcome = 'delivered' | 'failed';

/** Puerto de persistencia del agregado `Order` (ADR-0003). */
export interface OrderRepository {
  /** Escritura condicional: `attribute_not_exists(orderId)`. */
  create(order: OrderSnapshot): Promise<void>;
  findById(orderId: string): Promise<OrderSnapshot | null>;
  findByIdempotencyKey(idempotencyKey: string): Promise<OrderSnapshot | null>;
  listRecent(limit: number, cursor: string | null): Promise<OrderPage>;
  listByStatus(status: OrderStatus, limit: number): Promise<readonly OrderSnapshot[]>;
  /**
   * `ADD deliveredCount :1` — incremento atómico (CRITERIO-2.1). Devuelve el pedido
   * ya actualizado para poder derivar su nuevo estado sin un read-modify-write.
   */
  incrementOutcome(orderId: string, outcome: DishOutcome, now: string): Promise<OrderSnapshot | null>;
  updateStatus(orderId: string, status: OrderStatus, now: string): Promise<void>;
  /**
   * Compensación de la saga de creación: borra un pedido que quedó persistido pero
   * cuyo `OrderPlaced` nunca llegó a publicarse. Idempotente: borrar algo inexistente
   * no es un error. Ver `CreateOrderUseCase`.
   */
  delete(orderId: string): Promise<void>;
  deleteAll(limit: number): Promise<number>;
}
