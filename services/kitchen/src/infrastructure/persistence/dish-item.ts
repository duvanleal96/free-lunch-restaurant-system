import { DishStatusSchema } from '@restaurant/contracts';
import { z } from 'zod';
import type { DishSnapshot } from '../../domain/dish.entity.js';

export const DishItemSchema = z.object({
  dishId: z.string(),
  orderId: z.string(),
  recipeId: z.string(),
  status: DishStatusSchema,
  attempts: z.number().int().nonnegative(),
  deliveredAt: z.string().nullable().default(null),
  failureReason: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const toSnapshot = (item: unknown): DishSnapshot | null => {
  const parsed = DishItemSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
};
