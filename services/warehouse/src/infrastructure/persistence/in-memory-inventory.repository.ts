import { INGREDIENTS, type Ingredient, type RecipeIngredient } from '@restaurant/contracts';
import { InsufficientStockError, ReservationAlreadyExistsError } from '../../domain/errors.js';
import {
  aggregateIngredients,
  computeMissing,
  type InventorySnapshot,
  type Reservation,
} from '../../domain/inventory.js';
import type { InventoryRepository } from '../../domain/ports/inventory-repository.port.js';

/**
 * Adaptador en memoria del puerto `InventoryRepository` (ADR-0003).
 *
 * Replica la semántica que importa de DynamoDB: `reserve` valida y aplica los N
 * descuentos **sin un solo `await` intermedio**, así que en el bucle de eventos de
 * Node es tan indivisible como una `TransactWriteItems`. Es lo que permite que el test
 * de 100 reservas concurrentes sea una prueba real y no una simulación amable.
 */
export class InMemoryInventoryRepository implements InventoryRepository {
  private readonly stock = new Map<Ingredient, InventorySnapshot>();

  private readonly reservations = new Map<string, Reservation>();

  public constructor(initial: Partial<Record<Ingredient, number>> = {}) {
    for (const ingredient of INGREDIENTS) {
      const quantity = initial[ingredient];
      if (quantity !== undefined) {
        this.stock.set(ingredient, {
          ingredient,
          quantity,
          totalConsumed: 0,
          totalPurchased: 0,
          updatedAt: new Date(0).toISOString(),
        });
      }
    }
  }

  public async reserve(reservation: Reservation): Promise<void> {
    if (this.reservations.has(reservation.dishId)) {
      throw new ReservationAlreadyExistsError(reservation.dishId);
    }
    const items = aggregateIngredients(reservation.items);
    const available = new Map(
      [...this.stock.values()].map((item) => [item.ingredient as string, item.quantity]),
    );
    const missing = computeMissing(items, available);
    if (missing.length > 0) throw new InsufficientStockError(reservation.dishId, missing);

    for (const item of items) {
      const current = this.stock.get(item.ingredient);
      // Ingrediente ausente de la bodega: stock 0, así que falta la receta entera.
      if (!current) {
        throw new InsufficientStockError(reservation.dishId, [
          { ingredient: item.ingredient, quantity: item.quantity, required: item.quantity },
        ]);
      }
      this.stock.set(item.ingredient, {
        ...current,
        quantity: current.quantity - item.quantity,
        totalConsumed: current.totalConsumed + item.quantity,
        updatedAt: reservation.reservedAt,
      });
    }
    this.reservations.set(reservation.dishId, { ...reservation, items });
  }

  public async restock(ingredient: Ingredient, quantity: number, now: string): Promise<void> {
    const current = this.stock.get(ingredient);
    this.stock.set(ingredient, {
      ingredient,
      quantity: (current?.quantity ?? 0) + quantity,
      totalConsumed: current?.totalConsumed ?? 0,
      totalPurchased: (current?.totalPurchased ?? 0) + quantity,
      updatedAt: now,
    });
  }

  public async compensate(dishId: string, now: string): Promise<readonly RecipeIngredient[]> {
    const reservation = this.reservations.get(dishId);
    if (!reservation) return [];
    this.reservations.delete(dishId);
    for (const item of reservation.items) {
      const current = this.stock.get(item.ingredient);
      this.stock.set(item.ingredient, {
        ingredient: item.ingredient,
        quantity: (current?.quantity ?? 0) + item.quantity,
        totalConsumed: Math.max(0, (current?.totalConsumed ?? 0) - item.quantity),
        totalPurchased: current?.totalPurchased ?? 0,
        updatedAt: now,
      });
    }
    return reservation.items;
  }

  public async findReservation(dishId: string): Promise<Reservation | null> {
    return this.reservations.get(dishId) ?? null;
  }

  public async list(): Promise<readonly InventorySnapshot[]> {
    return [...this.stock.values()];
  }

  public async seed(quantityPerIngredient: number, now: string): Promise<number> {
    let created = 0;
    for (const ingredient of INGREDIENTS) {
      if (this.stock.has(ingredient)) continue;
      this.stock.set(ingredient, {
        ingredient,
        quantity: quantityPerIngredient,
        totalConsumed: 0,
        totalPurchased: 0,
        updatedAt: now,
      });
      created += 1;
    }
    return created;
  }

  /** Atajo de aserción para los tests. */
  public quantityOf(ingredient: Ingredient): number {
    return this.stock.get(ingredient)?.quantity ?? 0;
  }
}
