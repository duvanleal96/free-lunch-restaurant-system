import { z } from 'zod';

/** Máquina de estados del plato (spec §2, ARCHITECTURE.md §4). */
export const DishStatusSchema = z.enum([
  'PENDING', 'RECIPE_ASSIGNED', 'AWAITING_INGREDIENTS',
  'PURCHASING', 'PREPARING', 'DELIVERED', 'FAILED',
]);
export type DishStatus = z.infer<typeof DishStatusSchema>;

export const OrderStatusSchema = z.enum([
  'PENDING', 'IN_PROGRESS', 'COMPLETED', 'PARTIALLY_FAILED',
]);
export type OrderStatus = z.infer<typeof OrderStatusSchema>;

export const PurchaseStatusSchema = z.enum(['SUCCESS', 'NOT_AVAILABLE', 'UPSTREAM_ERROR']);
export type PurchaseStatus = z.infer<typeof PurchaseStatusSchema>;

/** Transiciones válidas. Cualquier otra es un error de dominio. */
export const VALID_DISH_TRANSITIONS: Readonly<Record<DishStatus, readonly DishStatus[]>> =
  Object.freeze({
    PENDING: ['RECIPE_ASSIGNED', 'FAILED'],
    RECIPE_ASSIGNED: ['AWAITING_INGREDIENTS', 'FAILED'],
    AWAITING_INGREDIENTS: ['PREPARING', 'PURCHASING', 'FAILED'],
    PURCHASING: ['AWAITING_INGREDIENTS', 'PREPARING', 'FAILED'],
    PREPARING: ['DELIVERED', 'FAILED'],
    DELIVERED: [],
    FAILED: [],
  });

/** Copy en español para el gerente, que no es técnico (regla de frontend.md). */
export const DISH_STATUS_LABEL_ES: Readonly<Record<DishStatus, string>> = Object.freeze({
  PENDING: 'En cola',
  RECIPE_ASSIGNED: 'Receta asignada',
  AWAITING_INGREDIENTS: 'Esperando ingredientes',
  PURCHASING: 'Comprando en la plaza',
  PREPARING: 'Preparando',
  DELIVERED: 'Entregado',
  FAILED: 'No se pudo preparar',
});

export const ORDER_STATUS_LABEL_ES: Readonly<Record<OrderStatus, string>> = Object.freeze({
  PENDING: 'Recibido',
  IN_PROGRESS: 'En preparación',
  COMPLETED: 'Completado',
  PARTIALLY_FAILED: 'Completado con fallos',
});
