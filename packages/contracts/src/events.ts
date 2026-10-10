import { z } from 'zod';
import { IngredientSchema } from './ingredients.js';
import { RecipeIngredientSchema } from './recipes.js';

/** Sobre común de todo evento de dominio (ARCHITECTURE.md §3). */
export const EventEnvelopeSchema = z.object({
  eventId: z.string().uuid(),        // RN-13: clave de idempotencia
  eventType: z.string(),
  version: z.literal(1),             // versionado explícito del contrato
  occurredAt: z.string().datetime(),
  correlationId: z.string(),         // orderId — atraviesa toda la saga
  causationId: z.string(),           // eventId del evento padre
  payload: z.unknown(),
});
export type EventEnvelope<T = unknown> =
  Omit<z.infer<typeof EventEnvelopeSchema>, 'payload'> & { payload: T };

export const EVENT_TYPES = [
  'OrderPlaced', 'DishCreated', 'IngredientsReserved', 'IngredientsShortage',
  'IngredientsPurchased', 'PurchaseFailed', 'DishDelivered', 'DishFailed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const MissingIngredientSchema = z.object({
  ingredient: IngredientSchema,
  /** Unidades que FALTAN: `required - stock` en el momento en que falló la reserva. */
  quantity: z.number().int().positive(),
  /**
   * Unidades que el plato necesita EN TOTAL de este ingrediente.
   *
   * Sin este dato el market no puede decidir si una compra previa ya cubrió al plato:
   * con stock 1 y receta de 2, el faltante es 1 y `stock >= faltante` daría "cubierto"
   * aunque el plato siga sin poder prepararse. Ver CRITERIO-2.2 y CRITERIO-2.7.
   */
  required: z.number().int().positive(),
});
export type MissingIngredient = z.infer<typeof MissingIngredientSchema>;

export const OrderPlacedSchema = z.object({
  orderId: z.string(), quantity: z.number().int().positive(), requestedAt: z.string().datetime(),
});
export const DishCreatedSchema = z.object({
  dishId: z.string(), orderId: z.string(), recipeId: z.string(),
  ingredients: z.array(RecipeIngredientSchema).min(1),
});
export const IngredientsReservedSchema = z.object({
  dishId: z.string(), orderId: z.string(), reservedAt: z.string().datetime(),
});
export const IngredientsShortageSchema = z.object({
  dishId: z.string(), orderId: z.string(),
  missing: z.array(MissingIngredientSchema).min(1),
  attempt: z.number().int().nonnegative(),
});
export const IngredientsPurchasedSchema = z.object({
  ingredient: IngredientSchema, quantity: z.number().int().positive(),
  purchaseId: z.string(), dishId: z.string().optional(),
});
export const PurchaseFailedSchema = z.object({
  ingredient: IngredientSchema, purchaseId: z.string(),
  reason: z.enum(['NOT_AVAILABLE', 'UPSTREAM_ERROR']),
  attempt: z.number().int().positive(),
});
export const DishDeliveredSchema = z.object({
  dishId: z.string(), orderId: z.string(), recipeId: z.string(), deliveredAt: z.string().datetime(),
});
export const DishFailedSchema = z.object({
  dishId: z.string(), orderId: z.string(), reason: z.string(),
});

export type OrderPlaced = z.infer<typeof OrderPlacedSchema>;
export type DishCreated = z.infer<typeof DishCreatedSchema>;
export type IngredientsReserved = z.infer<typeof IngredientsReservedSchema>;
export type IngredientsShortage = z.infer<typeof IngredientsShortageSchema>;
export type IngredientsPurchased = z.infer<typeof IngredientsPurchasedSchema>;
export type PurchaseFailed = z.infer<typeof PurchaseFailedSchema>;
export type DishDelivered = z.infer<typeof DishDeliveredSchema>;
export type DishFailed = z.infer<typeof DishFailedSchema>;

/** Validación obligatoria al publicar Y al consumir (regla de backend.md). */
export const EVENT_PAYLOAD_SCHEMAS = {
  OrderPlaced: OrderPlacedSchema,
  DishCreated: DishCreatedSchema,
  IngredientsReserved: IngredientsReservedSchema,
  IngredientsShortage: IngredientsShortageSchema,
  IngredientsPurchased: IngredientsPurchasedSchema,
  PurchaseFailed: PurchaseFailedSchema,
  DishDelivered: DishDeliveredSchema,
  DishFailed: DishFailedSchema,
} as const satisfies Record<EventType, z.ZodTypeAny>;
