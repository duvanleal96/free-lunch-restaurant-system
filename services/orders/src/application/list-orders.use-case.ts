import type { OrderResponse } from '@restaurant/contracts';
import { Order } from '../domain/order.entity.js';
import type { OrderRepository } from '../domain/ports/order-repository.port.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

export interface OrdersPage {
  readonly items: readonly OrderResponse[];
  readonly nextCursor: string | null;
}

export class ListOrdersUseCase {
  public constructor(private readonly orders: OrderRepository) {}

  public async execute(limit: number, cursor: string | null): Promise<OrdersPage> {
    const size = Math.min(Math.max(1, Math.floor(limit)), MAX_PAGE_SIZE);
    const page = await this.orders.listRecent(size, cursor);
    return {
      items: page.items.map((snapshot) => Order.restore(snapshot).toResponse()),
      nextCursor: page.nextCursor,
    };
  }
}
