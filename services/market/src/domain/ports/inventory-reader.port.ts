import type { Ingredient } from '@restaurant/contracts';

/**
 * Lectura del stock actual para el single-flight (CRITERIO-2.7).
 *
 * `market` no escribe jamás en el inventario — eso es de `warehouse`. Solo necesita
 * mirar antes de gastar una llamada a la plaza, así que el adaptador se despliega con
 * permisos IAM de solo lectura (`dynamodb:GetItem`) sobre la tabla `inventory`.
 */
export interface InventoryReader {
  quantityOf(ingredient: Ingredient): Promise<number>;
}
