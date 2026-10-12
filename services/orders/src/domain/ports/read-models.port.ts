import type {
  DishResponse,
  DishStatus,
  InventoryItemResponse,
  PurchaseResponse,
} from '@restaurant/contracts';
import type { DeliveredSample } from '../dashboard.js';

/**
 * Puertos de SOLO LECTURA que alimentan el agregado del dashboard (HU-03).
 *
 * `orders` es el único servicio con Function URL pública (ARCHITECTURE.md §2), así que
 * es quien compone la vista. Para no romper "una tabla por microservicio" el acceso es
 * de solo lectura y se hace cumplir con IAM (`dynamodb:Query`/`BatchGetItem`, nunca
 * `PutItem`) sobre las tablas de kitchen, warehouse y market.
 */
export interface InventoryRepository {
  /** Los 10 ingredientes son conocidos: se leen por clave, nunca con `Scan`. */
  list(): Promise<readonly InventoryItemResponse[]>;
}

export interface DishRepository {
  listByStatus(statuses: readonly DishStatus[], limit: number): Promise<readonly DishResponse[]>;
  /** Recuento real por estado, sin truncar. `Select: COUNT` no transfiere los ítems. */
  countByStatus(statuses: readonly DishStatus[]): Promise<number>;
  listByOrder(orderId: string, limit: number): Promise<readonly DishResponse[]>;
  /** Muestra de platos entregados para calcular el p95 de entrega. */
  sampleDelivered(limit: number): Promise<readonly DeliveredSample[]>;
}

export interface PurchaseRepository {
  listRecent(limit: number): Promise<readonly PurchaseResponse[]>;
}

/**
 * Puerto exclusivo del endpoint de administración de la demo (`POST /admin/reset`).
 *
 * Solo repone el inventario. `dishes` y `purchases` son historial de otros servicios y
 * `orders` no tiene —ni debe tener— permiso para borrarlos: su política de IAM concede
 * exactamente `dynamodb:UpdateItem` sobre `inventory` y nada más (infra/lib).
 */
export interface DemoResetGateway {
  reseedInventory(quantityPerIngredient: number, now: string): Promise<void>;
}
