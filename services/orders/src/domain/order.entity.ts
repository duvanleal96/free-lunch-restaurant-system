import {
  CreateOrderRequestSchema,
  type OrderResponse,
  type OrderStatus,
} from '@restaurant/contracts';
import { InvalidQuantityError } from './errors.js';

export interface OrderSnapshot {
  readonly orderId: string;
  readonly quantity: number;
  readonly status: OrderStatus;
  readonly deliveredCount: number;
  readonly failedCount: number;
  readonly idempotencyKey: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PlaceOrderInput {
  readonly orderId: string;
  readonly quantity: unknown;
  readonly idempotencyKey: string;
  readonly now: string;
}

/**
 * Agregado raíz del servicio `orders`.
 *
 * El estado NO se recalcula leyendo platos: se deriva de dos contadores que el consumer
 * incrementa con `ADD` atómico (CRITERIO-2.1). Así el pedido es correcto aunque los
 * eventos `DishDelivered` lleguen desordenados o repetidos.
 */
export class Order {
  private constructor(private readonly snapshot: OrderSnapshot) {}

  public static place(input: PlaceOrderInput): Order {
    const parsed = CreateOrderRequestSchema.shape.quantity.safeParse(input.quantity);
    if (!parsed.success) {
      throw new InvalidQuantityError(
        input.quantity,
        'debe ser un número entero entre 1 y 500',
      );
    }
    return new Order({
      orderId: input.orderId,
      quantity: parsed.data,
      status: 'PENDING',
      deliveredCount: 0,
      failedCount: 0,
      idempotencyKey: input.idempotencyKey,
      createdAt: input.now,
      updatedAt: input.now,
    });
  }

  public static restore(snapshot: OrderSnapshot): Order {
    return new Order(snapshot);
  }

  public get orderId(): string {
    return this.snapshot.orderId;
  }

  public get quantity(): number {
    return this.snapshot.quantity;
  }

  public get status(): OrderStatus {
    return this.snapshot.status;
  }

  public toSnapshot(): OrderSnapshot {
    return this.snapshot;
  }

  public toResponse(): OrderResponse {
    return {
      orderId: this.snapshot.orderId,
      quantity: this.snapshot.quantity,
      status: this.snapshot.status,
      deliveredCount: this.snapshot.deliveredCount,
      failedCount: this.snapshot.failedCount,
      createdAt: this.snapshot.createdAt,
      updatedAt: this.snapshot.updatedAt,
    };
  }
}

/**
 * Estado del pedido en función de sus contadores. Función pura: la misma entrada da
 * siempre el mismo estado, llegue el evento que llegue y en el orden que llegue.
 */
export const deriveOrderStatus = (
  quantity: number,
  deliveredCount: number,
  failedCount: number,
): OrderStatus => {
  const settled = deliveredCount + failedCount;
  if (settled >= quantity) return failedCount > 0 ? 'PARTIALLY_FAILED' : 'COMPLETED';
  if (settled > 0) return 'IN_PROGRESS';
  return 'PENDING';
};
