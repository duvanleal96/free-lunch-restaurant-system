import { etagMatches, header, json, noBody, weakEtag, type RouteHandler } from '@restaurant/platform';
import type { OrdersContainer } from '../../composition.js';

/**
 * `GET /api/v1/dashboard` — se consulta cada 2 s (CRITERIO-3.2).
 *
 * El `ETag` se calcula sobre el contenido SIN `generatedAt`: si nada cambió en la
 * operación, el polling devuelve `304` y no transfiere el cuerpo entero.
 */
export const getDashboardRoute =
  (container: OrdersContainer): RouteHandler =>
  async (event) => {
    const dashboard = await container.getDashboard.execute();
    const { generatedAt: _generatedAt, ...stable } = dashboard;
    const etag = weakEtag(stable);

    if (etagMatches(header(event, 'if-none-match'), etag)) {
      return noBody(304, { etag });
    }
    return json(200, dashboard, { etag });
  };
