import { json, type RouteHandler } from '@restaurant/platform';
import type { OrdersContainer } from '../../composition.js';

export const resetDemoRoute =
  (container: OrdersContainer): RouteHandler =>
  async () =>
    json(200, await container.resetDemo.execute());
