import {
  OrderResponseSchema,
  PaginatedSchema,
  type OrderResponse,
} from '@restaurant/contracts';
import { API_BASE_URL, USE_MOCK } from '@/lib/env';
import { request } from '@/lib/api/http';
import { mockCreateOrder } from '@/lib/api/mock/engine';

const PaginatedOrdersSchema = PaginatedSchema(OrderResponseSchema);

export interface PaginatedOrders {
  readonly items: readonly OrderResponse[];
  readonly nextCursor: string | null;
}

/**
 * POST /api/v1/orders — crea un pedido de N platos.
 * El `Idempotency-Key` lo genera el hook y se envía en el header: dos peticiones
 * con la misma clave crean un solo pedido (CRITERIO-1.3).
 */
export async function createOrder(
  quantity: number,
  idempotencyKey: string,
): Promise<OrderResponse> {
  if (USE_MOCK) {
    await delay(250);
    return OrderResponseSchema.parse(mockCreateOrder(quantity, idempotencyKey));
  }
  return request({
    baseUrl: API_BASE_URL,
    path: '/api/v1/orders',
    method: 'POST',
    body: { quantity },
    headers: { 'Idempotency-Key': idempotencyKey },
    schema: OrderResponseSchema,
  });
}

/** GET /api/v1/orders — historial paginado de pedidos. */
export async function getOrders(cursor?: string): Promise<PaginatedOrders> {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  return request({
    baseUrl: API_BASE_URL,
    path: `/api/v1/orders${query}`,
    schema: PaginatedOrdersSchema,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
