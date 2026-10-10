import { OrderStatusSchema } from '@restaurant/contracts';
import { z } from 'zod';
import type { OrderSnapshot } from '../../domain/order.entity.js';

/**
 * Documento tal y como vive en DynamoDB. Se valida al LEER como defensa contra el
 * drift de esquema (`.claude/rules/database.md`): nunca se devuelve el ítem crudo.
 */
export const OrderItemSchema = z.object({
  orderId: z.string(),
  quantity: z.number().int(),
  status: OrderStatusSchema,
  deliveredCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  idempotencyKey: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const toSnapshot = (item: unknown): OrderSnapshot | null => {
  const parsed = OrderItemSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
};

export const toItem = (snapshot: OrderSnapshot): OrderItem => ({ ...snapshot });
