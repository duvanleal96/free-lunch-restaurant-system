import { header, json, parseBody, type RouteHandler } from '@restaurant/platform';
import { z } from 'zod';
import type { OrdersContainer } from '../../composition.js';

/**
 * El cuerpo se acepta con `quantity` sin tipar a propósito.
 *
 * Quien decide si la cantidad es válida es el dominio (`Order.place`), no el borde: así
 * un `0`, un `2.5` o un `"cincuenta"` producen `INVALID_QUANTITY` —el código que exige
 * CRITERIO-1.2— y no un genérico `INVALID_BODY`.
 */
const CreateOrderBodySchema = z.object({ quantity: z.unknown() });

/**
 * `POST /api/v1/orders` — HU-01.
 *
 * El handler solo hace tres cosas: parsear la petición, delegar en el caso de uso y
 * elegir el código HTTP. Cero lógica de negocio (`.claude/rules/backend.md`).
 */
export const createOrderRoute =
  (container: OrdersContainer): RouteHandler =>
  async (event) => {
    const body = parseBody(event, CreateOrderBodySchema);
    const result = await container.createOrder.execute({
      quantity: body.quantity,
      idempotencyKey: header(event, 'idempotency-key'),
    });
    // CRITERIO-1.3: la segunda petición con la misma clave responde 200, no 202.
    return json(result.created ? 202 : 200, result.order);
  };
