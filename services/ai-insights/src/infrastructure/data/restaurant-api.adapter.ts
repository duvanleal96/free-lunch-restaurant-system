import {
  API_PREFIX,
  DashboardResponseSchema,
  OrderResponseSchema,
  PurchaseResponseSchema,
  type DashboardResponse,
  type Ingredient,
  type OrderResponse,
  type PurchaseResponse,
} from '@restaurant/contracts';
import { z } from 'zod';
import type { RestaurantDataReader } from '../../domain/ports/restaurant-data-reader.port.js';

/** Acepta tanto `[...]` como `{ items: [...] }` sin acoplarse a un formato u otro. */
function listOf<T extends z.ZodTypeAny>(item: T) {
  return z.union([z.array(item), z.object({ items: z.array(item) })]);
}

const OrdersPayloadSchema = listOf(OrderResponseSchema);
const PurchasesPayloadSchema = listOf(PurchaseResponseSchema);

function unwrap<T>(payload: T[] | { items: T[] }): readonly T[] {
  return Array.isArray(payload) ? payload : payload.items;
}

export interface RestaurantApiOptions {
  readonly baseUrl: string;
  readonly timeoutMs: number;
}

/**
 * Cliente HTTP de la API pública de `orders`. Sin framework, `fetch` nativo de Node 22,
 * timeout explícito y validación Zod de todo lo que entra (LIN-DEV-003).
 */
export class RestaurantApiReader implements RestaurantDataReader {
  private readonly baseUrl: string;

  constructor(private readonly options: RestaurantApiOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
  }

  async getDashboard(): Promise<DashboardResponse> {
    return DashboardResponseSchema.parse(await this.getJson('/dashboard'));
  }

  async getOrders(limit: number): Promise<readonly OrderResponse[]> {
    const payload = await this.getJson(`/orders?limit=${encodeURIComponent(String(limit))}`);
    return unwrap(OrdersPayloadSchema.parse(payload)).slice(0, limit);
  }

  async getPurchases(ingredient?: Ingredient): Promise<readonly PurchaseResponse[]> {
    const query = ingredient === undefined ? '' : `?ingredient=${encodeURIComponent(ingredient)}`;
    const payload = await this.getJson(`/purchases${query}`);
    const purchases = unwrap(PurchasesPayloadSchema.parse(payload));
    return ingredient === undefined
      ? purchases
      : purchases.filter((purchase) => purchase.ingredient === ingredient);
  }

  private async getJson(path: string): Promise<unknown> {
    const url = `${this.baseUrl}${API_PREFIX}${path}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });

    if (!response.ok) {
      throw new Error(`GET ${path} respondió ${response.status}`);
    }
    return (await response.json()) as unknown;
  }
}
