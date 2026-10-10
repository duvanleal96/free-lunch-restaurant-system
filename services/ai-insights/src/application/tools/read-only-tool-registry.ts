import {
  DishStatusSchema,
  IngredientSchema,
  RECIPES,
  type DishStatus,
  type Ingredient,
} from '@restaurant/contracts';
import { UnknownToolError } from '../../domain/errors.js';
import { READ_ONLY_TOOLS, isReadOnlyToolName } from '../../domain/tool-catalog.js';
import type { ToolDefinition } from '../../domain/tool-catalog.js';
import type { LlmToolCall } from '../../domain/ports/llm-provider.port.js';
import type { ToolRegistry } from '../../domain/ports/tool-registry.port.js';
import type { RestaurantDataReader } from '../../domain/ports/restaurant-data-reader.port.js';

const RECENT_ORDERS_LIMIT = 20;
const ALL_ORDERS_LIMIT = 50;

/**
 * Implementación del catálogo cerrado. Cada herramienta es una lectura de la API
 * pública de `orders`; ninguna escribe, ninguna acepta consulta libre (CRITERIO-4.5).
 */
export class ReadOnlyToolRegistry implements ToolRegistry {
  constructor(private readonly reader: RestaurantDataReader) {}

  definitions(): readonly ToolDefinition[] {
    return READ_ONLY_TOOLS;
  }

  async execute(call: LlmToolCall): Promise<unknown> {
    if (!isReadOnlyToolName(call.name)) throw new UnknownToolError(call.name);

    switch (call.name) {
      case 'getInventory':
        return this.getInventory();
      case 'getOrdersSummary':
        return this.getOrdersSummary(readString(call.args, 'range'));
      case 'getPurchaseHistory':
        return this.getPurchaseHistory(readString(call.args, 'ingredient'));
      case 'getRecipes':
        return getRecipes();
      case 'getDishStatus':
        return this.getDishStatus(readString(call.args, 'status'));
    }
  }

  private async getInventory(): Promise<unknown> {
    const dashboard = await this.reader.getDashboard();
    return {
      inventory: dashboard.inventory.map((item) => ({
        ingredient: item.ingredient,
        quantity: item.quantity,
      })),
      generatedAt: dashboard.generatedAt,
    };
  }

  private async getOrdersSummary(range: string | undefined): Promise<unknown> {
    const limit = range === 'all' ? ALL_ORDERS_LIMIT : RECENT_ORDERS_LIMIT;
    const orders = await this.reader.getOrders(limit);
    return {
      count: orders.length,
      dishesRequested: orders.reduce((sum, order) => sum + order.quantity, 0),
      dishesDelivered: orders.reduce((sum, order) => sum + order.deliveredCount, 0),
      dishesFailed: orders.reduce((sum, order) => sum + order.failedCount, 0),
      orders: orders.map((order) => ({
        orderId: order.orderId,
        quantity: order.quantity,
        status: order.status,
        deliveredCount: order.deliveredCount,
        failedCount: order.failedCount,
        createdAt: order.createdAt,
      })),
    };
  }

  private async getPurchaseHistory(rawIngredient: string | undefined): Promise<unknown> {
    const ingredient = parseIngredient(rawIngredient);
    if (rawIngredient !== undefined && ingredient === undefined) {
      return { error: `"${rawIngredient}" no es uno de los 10 ingredientes del restaurante.` };
    }

    const purchases =
      ingredient === undefined
        ? await this.reader.getPurchases()
        : await this.reader.getPurchases(ingredient);

    return {
      ingredient: ingredient ?? 'todos',
      attempts: purchases.length,
      successful: purchases.filter((p) => p.status === 'SUCCESS').length,
      notAvailable: purchases.filter((p) => p.status === 'NOT_AVAILABLE').length,
      upstreamErrors: purchases.filter((p) => p.status === 'UPSTREAM_ERROR').length,
      unitsBought: purchases.reduce((sum, p) => sum + p.quantitySold, 0),
      purchases: purchases.map((p) => ({
        ingredient: p.ingredient,
        quantityRequested: p.quantityRequested,
        quantitySold: p.quantitySold,
        status: p.status,
        attempt: p.attempt,
        createdAt: p.createdAt,
      })),
    };
  }

  private async getDishStatus(rawStatus: string | undefined): Promise<unknown> {
    const status = parseDishStatus(rawStatus);
    if (rawStatus !== undefined && status === undefined) {
      return { error: `"${rawStatus}" no es un estado válido de plato.` };
    }

    const dashboard = await this.reader.getDashboard();
    const counters: Record<string, number> = {};
    for (const dish of dashboard.dishesInProgress) {
      counters[dish.status] = (counters[dish.status] ?? 0) + 1;
    }
    counters['DELIVERED'] = dashboard.stats.totalDelivered;
    counters['FAILED'] = dashboard.stats.totalFailed;

    const dishes = dashboard.dishesInProgress
      .filter((dish) => status === undefined || dish.status === status)
      .map((dish) => ({
        dishId: dish.dishId,
        orderId: dish.orderId,
        recipeId: dish.recipeId,
        status: dish.status,
        attempts: dish.attempts,
      }));

    return {
      filter: status ?? 'sin filtro',
      countByStatus: counters,
      totalInProgress: dashboard.stats.totalInProgress,
      matching: dishes.length,
      dishes,
      generatedAt: dashboard.generatedAt,
    };
  }
}

function getRecipes(): unknown {
  return {
    count: RECIPES.length,
    recipes: RECIPES.map((recipe) => ({
      recipeId: recipe.recipeId,
      name: recipe.name,
      ingredients: recipe.ingredients,
    })),
  };
}

function readString(args: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = args[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function parseIngredient(value: string | undefined): Ingredient | undefined {
  if (value === undefined) return undefined;
  const parsed = IngredientSchema.safeParse(value.toLowerCase());
  return parsed.success ? parsed.data : undefined;
}

function parseDishStatus(value: string | undefined): DishStatus | undefined {
  if (value === undefined) return undefined;
  const parsed = DishStatusSchema.safeParse(value.toUpperCase());
  return parsed.success ? parsed.data : undefined;
}
