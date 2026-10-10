import { z } from 'zod';
import { IngredientSchema } from './ingredients.js';
import { RecipeSchema } from './recipes.js';
import { DishStatusSchema, OrderStatusSchema, PurchaseStatusSchema } from './domain-enums.js';

export const API_PREFIX = '/api/v1';

/** CRITERIO-1.2: cantidad entera entre 1 y 500. */
export const MAX_DISHES_PER_ORDER = 500;
export const CreateOrderRequestSchema = z.object({
  quantity: z.number().int().min(1).max(MAX_DISHES_PER_ORDER),
});
export type CreateOrderRequest = z.infer<typeof CreateOrderRequestSchema>;

export const OrderResponseSchema = z.object({
  orderId: z.string(), quantity: z.number().int(), status: OrderStatusSchema,
  deliveredCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(),
});
export type OrderResponse = z.infer<typeof OrderResponseSchema>;

export const DishResponseSchema = z.object({
  dishId: z.string(), orderId: z.string(), recipeId: z.string(),
  status: DishStatusSchema, attempts: z.number().int().nonnegative(),
  deliveredAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type DishResponse = z.infer<typeof DishResponseSchema>;

export const InventoryItemResponseSchema = z.object({
  ingredient: IngredientSchema, quantity: z.number().int().nonnegative(),
  updatedAt: z.string().datetime(),
});
export type InventoryItemResponse = z.infer<typeof InventoryItemResponseSchema>;

export const PurchaseResponseSchema = z.object({
  purchaseId: z.string(), ingredient: IngredientSchema,
  quantityRequested: z.number().int(), quantitySold: z.number().int().nonnegative(),
  status: PurchaseStatusSchema, attempt: z.number().int().positive(),
  latencyMs: z.number().int().nonnegative(), createdAt: z.string().datetime(),
});
export type PurchaseResponse = z.infer<typeof PurchaseResponseSchema>;

/** HU-03: los cinco bloques obligatorios en una sola respuesta. */
export const DashboardResponseSchema = z.object({
  inventory: z.array(InventoryItemResponseSchema),
  dishesInProgress: z.array(DishResponseSchema),
  recentOrders: z.array(OrderResponseSchema),
  recentPurchases: z.array(PurchaseResponseSchema),
  recipes: z.array(RecipeSchema),
  stats: z.object({
    totalDelivered: z.number().int().nonnegative(),
    totalInProgress: z.number().int().nonnegative(),
    totalFailed: z.number().int().nonnegative(),
    p95DeliveryMs: z.number().nonnegative(),
  }),
  generatedAt: z.string().datetime(),
});
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;

export const PaginatedSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });

/** HU-04: la criticidad la calcula el sistema, nunca el modelo (RN-14). */
export const BriefingResponseSchema = z.object({
  summary: z.string(),
  bottleneck: z.object({
    ingredient: IngredientSchema,
    criticality: z.number(),
    stock: z.number().int().nonnegative(),
    expectedDemand: z.number().nonnegative(),
  }).nullable(),
  recommendations: z.array(z.string()),
  generatedAt: z.string().datetime(),
  cached: z.boolean(),
});
export type BriefingResponse = z.infer<typeof BriefingResponseSchema>;

export const ChatRequestSchema = z.object({
  message: z.string().min(1).max(1000),
  history: z.array(z.object({
    role: z.enum(['user', 'model']), text: z.string(),
  })).max(20).default([]),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

export const ChatResponseSchema = z.object({
  reply: z.string(), toolsUsed: z.array(z.string()),
});
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

/** Formato uniforme de error en toda la API. */
export const ERROR_CODES = [
  'INVALID_QUANTITY', 'MISSING_IDEMPOTENCY_KEY', 'INVALID_BODY',
  'ORDER_NOT_FOUND', 'NOT_FOUND', 'ORDER_IN_PROGRESS', 'AI_UNAVAILABLE', 'INTERNAL_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES), message: z.string(), traceId: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
