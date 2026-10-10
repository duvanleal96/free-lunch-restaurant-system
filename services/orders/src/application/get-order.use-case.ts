import type { DishResponse, OrderResponse } from '@restaurant/contracts';
import { OrderNotFoundError } from '../domain/errors.js';
import { Order } from '../domain/order.entity.js';
import type { OrderRepository } from '../domain/ports/order-repository.port.js';
import type { DishRepository } from '../domain/ports/read-models.port.js';

export interface OrderDetail extends OrderResponse {
  readonly dishes: readonly DishResponse[];
}

const MAX_DISHES = 500;

export class GetOrderUseCase {
  public constructor(
    private readonly orders: OrderRepository,
    private readonly dishes: DishRepository,
  ) {}

  public async execute(orderId: string): Promise<OrderDetail> {
    const snapshot = await this.orders.findById(orderId);
    if (!snapshot) throw new OrderNotFoundError(orderId);
    const dishes = await this.dishes.listByOrder(orderId, MAX_DISHES);
    return { ...Order.restore(snapshot).toResponse(), dishes };
  }
}
