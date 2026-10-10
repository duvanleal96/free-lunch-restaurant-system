import type { PurchaseSnapshot } from '../purchase.entity.js';

export interface PurchaseRepository {
  /** RN-09: se registra cada intento, exitoso o no. */
  record(purchase: PurchaseSnapshot): Promise<void>;
  listRecentByIngredient(
    ingredient: string,
    limit: number,
  ): Promise<readonly PurchaseSnapshot[]>;
}
