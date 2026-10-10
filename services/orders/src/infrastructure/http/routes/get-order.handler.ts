import { json, type RouteHandler } from '@restaurant/platform';
import type { OrdersContainer } from '../../composition.js';

export const getOrderRoute =
  (container: OrdersContainer): RouteHandler =>
  async (_event, match) => {
    const detail = await container.getOrder.execute(match.params['orderId'] ?? '');
    return json(200, detail);
  };
