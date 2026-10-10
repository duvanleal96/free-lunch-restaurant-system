import { IngredientSchema, RecipeIngredientSchema } from '@restaurant/contracts';
import { z } from 'zod';
import type { InventorySnapshot, Reservation } from '../../domain/inventory.js';

export const InventoryItemSchema = z.object({
  ingredient: IngredientSchema,
  quantity: z.number().int().nonnegative(),
  totalConsumed: z.number().int().nonnegative().default(0),
  totalPurchased: z.number().int().nonnegative().default(0),
  updatedAt: z.string(),
});

export const ReservationItemSchema = z.object({
  dishId: z.string(),
  orderId: z.string(),
  items: z.array(RecipeIngredientSchema).min(1),
  reservedAt: z.string(),
});

export const toSnapshot = (item: unknown): InventorySnapshot | null => {
  const parsed = InventoryItemSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
};

export const toReservation = (item: unknown): Reservation | null => {
  const parsed = ReservationItemSchema.safeParse(item);
  return parsed.success ? parsed.data : null;
};
