import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { API_PREFIX } from '@restaurant/contracts';
import {
  createRouter,
  errorResponse,
  newTraceId,
  noBody,
  type Route,
} from '@restaurant/platform';
import { getContainer } from '../composition.js';
import { toHttpError } from './error-mapper.js';
import { createOrderRoute } from './routes/create-order.handler.js';
import { getDashboardRoute } from './routes/get-dashboard.handler.js';
import { getOrderRoute } from './routes/get-order.handler.js';
import { listOrdersRoute } from './routes/list-orders.handler.js';
import {
  getInventoryRoute,
  getPurchasesRoute,
  getRecipesRoute,
} from './routes/read-only.handlers.js';
import { resetDemoRoute } from './routes/reset-demo.handler.js';

// Composition root: fuera del handler para reutilizarse en invocaciones calientes.
const container = getContainer();

const CORS_HEADERS: Readonly<Record<string, string>> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,idempotency-key,if-none-match',
  'access-control-max-age': '600',
};

const routes: readonly Route[] = [
  { method: 'POST', pattern: `${API_PREFIX}/orders`, handler: createOrderRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/orders`, handler: listOrdersRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/orders/{orderId}`, handler: getOrderRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/dashboard`, handler: getDashboardRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/inventory`, handler: getInventoryRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/purchases`, handler: getPurchasesRoute(container) },
  { method: 'GET', pattern: `${API_PREFIX}/recipes`, handler: getRecipesRoute() },
  { method: 'POST', pattern: `${API_PREFIX}/admin/reset`, handler: resetDemoRoute(container) },
];

// `ORDER_NOT_FOUND` es el único código 404 del enum cerrado de `@restaurant/contracts`;
// el mensaje desambigua que se trata de la ruta y no de un pedido concreto.
const router = createRouter(routes, (event) =>
  errorResponse(
    404,
    'ORDER_NOT_FOUND',
    'La ruta solicitada no existe en esta API',
    event.requestContext?.requestId ?? newTraceId(),
  ),
);

/**
 * Único punto de entrada HTTP del servicio. Es una función Lambda sobre el evento
 * nativo `APIGatewayProxyEventV2`: no hay servidor, ni middleware, ni framework.
 */
export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> => {
  const traceId = event.requestContext?.requestId ?? newTraceId();

  if ((event.requestContext?.http?.method ?? 'GET') === 'OPTIONS') {
    return noBody(204, CORS_HEADERS);
  }

  try {
    const response = await router(event);
    return { ...response, headers: { ...response.headers, ...CORS_HEADERS } };
  } catch (error) {
    const response = toHttpError(error, traceId, container.logger);
    return { ...response, headers: { ...response.headers, ...CORS_HEADERS } };
  }
};
