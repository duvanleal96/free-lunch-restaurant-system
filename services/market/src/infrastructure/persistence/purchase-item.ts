import { IngredientSchema, PurchaseStatusSchema } from '@restaurant/contracts';
import { z } from 'zod';
import type { PurchaseSnapshot } from '../../domain/purchase.entity.js';

export const PurchaseItemSchema = z.object({
  purchaseId: z.string(),
  ingredient: IngredientSchema,
  quantityRequested: z.number().int(),
  quantitySold: z.number().int().nonnegative(),
  status: PurchaseStatusSchema,
  attempt: z.number().int().positive(),
  latencyMs: z.number().int().nonnegative(),
  dishId: z.string().nullable().default(null),
  createdAt: z.string(),
});

export const toSnapshot = (item: unknown): PurchaseSnapshot | null => {
  const parsed = PurchaseItemSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
};
