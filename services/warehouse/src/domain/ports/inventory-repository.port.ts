import type { Ingredient, RecipeIngredient } from '@restaurant/contracts';
import type { InventorySnapshot, Reservation } from '../inventory.js';

/**
 * Puerto del inventario (ADR-0003/0004).
 *
 * `reserve` es la operación crítica del sistema: descuenta los N ingredientes de un
 * plato **todo-o-nada** (RN-12). O lanza `InsufficientStockError` con los faltantes
 * exactos, o deja el inventario con los N descuentos aplicados. Nunca un estado medio.
 */
export interface InventoryRepository {
  reserve(reservation: Reservation): Promise<void>;
  /** Reposición tras comprar en la plaza: `ADD quantity :bought`, atómico. */
  restock(ingredient: Ingredient, quantity: number, now: string): Promise<void>;
  /** Compensación de la saga (ADR-0005): devuelve lo reservado y borra la reserva. */
  compensate(dishId: string, now: string): Promise<readonly RecipeIngredient[]>;
  findReservation(dishId: string): Promise<Reservation | null>;
  list(): Promise<readonly InventorySnapshot[]>;
  /** RN-01 — semilla idempotente de 5 unidades por ingrediente. */
  seed(quantityPerIngredient: number, now: string): Promise<number>;
}
