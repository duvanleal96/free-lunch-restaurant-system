import type {
  DashboardResponse,
  Ingredient,
  OrderResponse,
  PurchaseResponse,
} from '@restaurant/contracts';

/**
 * Única fuente de datos del servicio: la API pública del servicio `orders`.
 * Regla database-per-service: `ai-insights` NO accede a las tablas DynamoDB
 * de otros servicios. Como lee lo mismo que el dashboard, la IA no puede
 * contradecirlo (CRITERIO-4.1).
 */
export interface RestaurantDataReader {
  getDashboard(): Promise<DashboardResponse>;
  getOrders(limit: number): Promise<readonly OrderResponse[]>;
  getPurchases(ingredient?: Ingredient): Promise<readonly PurchaseResponse[]>;
}
