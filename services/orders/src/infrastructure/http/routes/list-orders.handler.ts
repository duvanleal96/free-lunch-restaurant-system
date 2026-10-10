import { json, query, type RouteHandler } from '@restaurant/platform';
import { DEFAULT_PAGE_SIZE } from '../../../application/list-orders.use-case.js';
import type { OrdersContainer } from '../../composition.js';

export const listOrdersRoute =
  (container: OrdersContainer): RouteHandler =>
  async (event) => {
    const rawLimit = Number(query(event, 'limit') ?? DEFAULT_PAGE_SIZE);
    const limit = Number.isFinite(rawLimit) ? rawLimit : DEFAULT_PAGE_SIZE;
    const page = await container.listOrders.execute(limit, query(event, 'cursor') ?? null);
    return json(200, page);
  };
