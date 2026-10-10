import { RECIPES } from '@restaurant/contracts';
import { json, type RouteHandler } from '@restaurant/platform';
import type { OrdersContainer } from '../../composition.js';

export const getInventoryRoute =
  (container: OrdersContainer): RouteHandler =>
  async () =>
    json(200, { items: await container.inventory.list() });

export const getPurchasesRoute =
  (container: OrdersContainer): RouteHandler =>
  async () =>
    json(200, { items: await container.purchases.listRecent(50) });

/** Las 6 recetas son una constante del contrato: no hay I/O, se cachea en el borde. */
export const getRecipesRoute = (): RouteHandler => async () =>
  json(200, { items: RECIPES }, { 'cache-control': 'public, max-age=300' });
