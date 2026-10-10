import {
  INGREDIENTS,
  INITIAL_STOCK_PER_INGREDIENT,
  RECIPES,
  RECIPE_BY_ID,
  EXPECTED_CONSUMPTION_PER_DISH,
  MAX_DISHES_PER_ORDER,
  type DashboardResponse,
  type DishResponse,
  type DishStatus,
  type Ingredient,
  type InventoryItemResponse,
  type OrderResponse,
  type PurchaseResponse,
  type BriefingResponse,
  type ChatResponse,
} from '@restaurant/contracts';

/**
 * Motor de demostración: reproduce la jornada completa (saga de cada plato,
 * faltantes, compras en la plaza y entregas) dentro del navegador, para poder
 * ver el dashboard funcionando mientras el backend aún no está desplegado.
 *
 * Respeta las mismas reglas de negocio que el backend: reserva todo-o-nada
 * (RN-12), inventario nunca negativo (RN-06), `quantitySold: 0` reintenta y no
 * falla el plato (RN-08) y toda compra queda registrada (RN-09).
 */

const STEP_MS = 350;
const DISHES_PER_STEP = 6;
const MAX_STEPS_PER_TICK = 60;
const DISHES_IN_PROGRESS_LIMIT = 24;
const RECENT_ORDERS_LIMIT = 10;
const RECENT_PURCHASES_LIMIT = 20;

interface MockDish extends DishResponse {
  deliveredAtMs: number | null;
  createdAtMs: number;
}

interface MockInventoryItem {
  quantity: number;
  updatedAt: string;
}

interface MockState {
  inventory: Map<Ingredient, MockInventoryItem>;
  orders: OrderResponse[];
  dishes: MockDish[];
  purchases: PurchaseResponse[];
  ordersByIdempotencyKey: Map<string, string>;
  deliveryDurationsMs: number[];
  lastStepAt: number;
  sequence: number;
}

function createState(): MockState {
  const now = new Date().toISOString();
  return {
    inventory: new Map(
      INGREDIENTS.map((ingredient) => [
        ingredient,
        { quantity: INITIAL_STOCK_PER_INGREDIENT, updatedAt: now },
      ]),
    ),
    orders: [],
    dishes: [],
    purchases: [],
    ordersByIdempotencyKey: new Map(),
    deliveryDurationsMs: [],
    lastStepAt: Date.now(),
    sequence: 0,
  };
}

let state: MockState = createState();

function nextId(prefix: string): string {
  state.sequence += 1;
  return `${prefix}-${state.sequence.toString().padStart(5, '0')}`;
}

function randomRecipeId(): string {
  const index = Math.floor(Math.random() * RECIPES.length);
  return RECIPES[index]?.recipeId ?? 'classic-burger';
}

function stockOf(ingredient: Ingredient): number {
  return state.inventory.get(ingredient)?.quantity ?? 0;
}

function setStock(ingredient: Ingredient, quantity: number): void {
  state.inventory.set(ingredient, {
    quantity: Math.max(0, quantity), // RN-06: nunca negativo
    updatedAt: new Date().toISOString(),
  });
}

/** RN-12: la reserva de los N ingredientes es todo-o-nada. */
function tryReserve(recipeId: string): { reserved: boolean; missing: Ingredient[] } {
  const recipe = RECIPE_BY_ID.get(recipeId);
  if (!recipe) return { reserved: true, missing: [] };

  const missing = recipe.ingredients
    .filter((item) => stockOf(item.ingredient) < item.quantity)
    .map((item) => item.ingredient);

  if (missing.length > 0) return { reserved: false, missing };

  for (const item of recipe.ingredients) {
    setStock(item.ingredient, stockOf(item.ingredient) - item.quantity);
  }
  return { reserved: true, missing: [] };
}

/** Compra en la plaza: a veces vende, a veces no hay, a veces no responde. */
function buyInMarket(ingredient: Ingredient, quantityRequested: number): void {
  const roll = Math.random();
  const latencyMs = 120 + Math.floor(Math.random() * 900);
  const attempt = state.purchases.filter(
    (purchase) => purchase.ingredient === ingredient && purchase.status !== 'SUCCESS',
  ).length + 1;

  let quantitySold = 0;
  let status: PurchaseResponse['status'] = 'NOT_AVAILABLE';

  if (roll < 0.72) {
    quantitySold = quantityRequested + Math.floor(Math.random() * 3);
    status = 'SUCCESS';
    setStock(ingredient, stockOf(ingredient) + quantitySold);
  } else if (roll < 0.9) {
    status = 'NOT_AVAILABLE'; // quantitySold = 0 → RN-08: se reintenta, no se falla el plato
  } else {
    status = 'UPSTREAM_ERROR';
  }

  // RN-09: toda compra se registra, exitosa o no.
  state.purchases.unshift({
    purchaseId: nextId('purchase'),
    ingredient,
    quantityRequested,
    quantitySold,
    status,
    attempt: Math.min(attempt, 99),
    latencyMs,
    createdAt: new Date().toISOString(),
  });
  if (state.purchases.length > 200) state.purchases.length = 200;
}

const NEXT_STATUS: Partial<Record<DishStatus, DishStatus>> = {
  PENDING: 'RECIPE_ASSIGNED',
  RECIPE_ASSIGNED: 'AWAITING_INGREDIENTS',
  PURCHASING: 'AWAITING_INGREDIENTS',
  PREPARING: 'DELIVERED',
};

function advanceDish(dish: MockDish): void {
  const now = new Date().toISOString();

  if (dish.status === 'AWAITING_INGREDIENTS') {
    const { reserved, missing } = tryReserve(dish.recipeId);
    dish.attempts += 1;
    if (reserved) {
      dish.status = 'PREPARING';
    } else {
      dish.status = 'PURCHASING';
      const ingredient = missing[0];
      const recipe = RECIPE_BY_ID.get(dish.recipeId);
      const required =
        recipe?.ingredients.find((item) => item.ingredient === ingredient)?.quantity ?? 1;
      if (ingredient) {
        // RN-07: se compra solo el faltante, no la cantidad total.
        buyInMarket(ingredient, Math.max(1, required - stockOf(ingredient)));
      }
    }
    return;
  }

  const next = NEXT_STATUS[dish.status];
  if (!next) return;

  dish.status = next;
  if (next === 'DELIVERED') {
    dish.deliveredAt = now;
    dish.deliveredAtMs = Date.now();
    state.deliveryDurationsMs.push(dish.deliveredAtMs - dish.createdAtMs);
    if (state.deliveryDurationsMs.length > 500) state.deliveryDurationsMs.shift();
    bumpOrder(dish.orderId);
  }
}

function bumpOrder(orderId: string): void {
  const order = state.orders.find((candidate) => candidate.orderId === orderId);
  if (!order) return;
  order.deliveredCount += 1;
  order.updatedAt = new Date().toISOString();
  const settled = order.deliveredCount + order.failedCount;
  if (settled >= order.quantity) {
    order.status = order.failedCount > 0 ? 'PARTIALLY_FAILED' : 'COMPLETED';
  } else {
    order.status = 'IN_PROGRESS';
  }
}

function step(): void {
  const active = state.dishes.filter(
    (dish) => dish.status !== 'DELIVERED' && dish.status !== 'FAILED',
  );
  for (const dish of active.slice(0, DISHES_PER_STEP)) {
    advanceDish(dish);
  }
}

/** Avanza la simulación en función del tiempo transcurrido desde la última lectura. */
function advanceSimulation(): void {
  const now = Date.now();
  const steps = Math.min(MAX_STEPS_PER_TICK, Math.floor((now - state.lastStepAt) / STEP_MS));
  if (steps <= 0) return;
  state.lastStepAt += steps * STEP_MS;
  for (let i = 0; i < steps; i += 1) step();
}

function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[Math.max(0, index)] ?? 0;
}

function inventorySnapshot(): InventoryItemResponse[] {
  return INGREDIENTS.map((ingredient) => ({
    ingredient,
    quantity: stockOf(ingredient),
    updatedAt: state.inventory.get(ingredient)?.updatedAt ?? new Date().toISOString(),
  }));
}

function toDishResponse(dish: MockDish): DishResponse {
  return {
    dishId: dish.dishId,
    orderId: dish.orderId,
    recipeId: dish.recipeId,
    status: dish.status,
    attempts: dish.attempts,
    deliveredAt: dish.deliveredAt,
    createdAt: dish.createdAt,
  };
}

// ---------------------------------------------------------------------------
// API simulada
// ---------------------------------------------------------------------------

export function mockGetDashboard(): DashboardResponse {
  advanceSimulation();

  const inProgress = state.dishes.filter(
    (dish) => dish.status !== 'DELIVERED' && dish.status !== 'FAILED',
  );

  return {
    inventory: inventorySnapshot(),
    dishesInProgress: inProgress.slice(0, DISHES_IN_PROGRESS_LIMIT).map(toDishResponse),
    recentOrders: state.orders.slice(0, RECENT_ORDERS_LIMIT),
    recentPurchases: state.purchases.slice(0, RECENT_PURCHASES_LIMIT),
    recipes: [...RECIPES],
    stats: {
      totalDelivered: state.dishes.filter((dish) => dish.status === 'DELIVERED').length,
      totalInProgress: inProgress.length,
      totalFailed: state.dishes.filter((dish) => dish.status === 'FAILED').length,
      p95DeliveryMs: percentile95(state.deliveryDurationsMs),
    },
    generatedAt: new Date().toISOString(),
  };
}

/** CRITERIO-1.3: el mismo `Idempotency-Key` devuelve siempre el mismo pedido. */
export function mockCreateOrder(quantity: number, idempotencyKey: string): OrderResponse {
  advanceSimulation();

  const existingId = state.ordersByIdempotencyKey.get(idempotencyKey);
  if (existingId) {
    const existing = state.orders.find((order) => order.orderId === existingId);
    if (existing) return existing;
  }

  const safeQuantity = Math.max(1, Math.min(MAX_DISHES_PER_ORDER, Math.trunc(quantity)));
  const now = new Date().toISOString();
  const order: OrderResponse = {
    orderId: nextId('order'),
    quantity: safeQuantity,
    status: 'PENDING',
    deliveredCount: 0,
    failedCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  state.orders.unshift(order);
  state.ordersByIdempotencyKey.set(idempotencyKey, order.orderId);

  const createdAtMs = Date.now();
  for (let i = 0; i < safeQuantity; i += 1) {
    state.dishes.push({
      dishId: nextId('dish'),
      orderId: order.orderId,
      recipeId: randomRecipeId(), // RN-03: receta aleatoria y uniforme
      status: 'PENDING',
      attempts: 0,
      deliveredAt: null,
      createdAt: now,
      createdAtMs,
      deliveredAtMs: null,
    });
  }

  return order;
}

/**
 * Briefing simulado. La criticidad se CALCULA (RN-14, ADR-0007):
 * `stock / (platos pendientes × consumo esperado por plato)`.
 */
export function mockGetBriefing(): BriefingResponse {
  advanceSimulation();

  const pending = state.dishes.filter(
    (dish) => dish.status !== 'DELIVERED' && dish.status !== 'FAILED',
  ).length;
  const delivered = state.dishes.filter((dish) => dish.status === 'DELIVERED').length;

  let bottleneck: BriefingResponse['bottleneck'] = null;
  if (pending > 0) {
    for (const ingredient of INGREDIENTS) {
      const expectedDemand = pending * EXPECTED_CONSUMPTION_PER_DISH[ingredient];
      if (expectedDemand <= 0) continue;
      const criticality = stockOf(ingredient) / expectedDemand;
      if (!bottleneck || criticality < bottleneck.criticality) {
        bottleneck = {
          ingredient,
          criticality: Number(criticality.toFixed(3)),
          stock: stockOf(ingredient),
          expectedDemand: Number(expectedDemand.toFixed(2)),
        };
      }
    }
  }

  const failedPurchases = state.purchases.filter(
    (purchase) => purchase.status !== 'SUCCESS',
  ).length;

  const summary =
    pending === 0 && delivered === 0
      ? 'Todavía no hay platos en preparación. Cuando hagas el primer pedido, aquí verás cómo avanza la jornada.'
      : `La jornada va en marcha: ${delivered} platos entregados y ${pending} en preparación. ` +
        (failedPurchases > 0
          ? `Hubo ${failedPurchases} compras en la plaza que no se concretaron; el sistema las está reintentando solo.`
          : 'Todas las compras en la plaza se concretaron sin problemas.');

  const recommendations = [
    bottleneck && bottleneck.criticality < 1
      ? `Vigila el ${bottleneck.ingredient}: con el ritmo actual puede faltar antes de terminar los pedidos.`
      : 'El inventario alcanza para los pedidos en curso.',
    pending > 100
      ? 'Hay muchos platos en cola. Considera repartir los pedidos en tandas más pequeñas.'
      : 'Puedes lanzar un nuevo pedido sin saturar la cocina.',
  ];

  return {
    summary,
    bottleneck,
    recommendations,
    generatedAt: new Date().toISOString(),
    cached: false,
  };
}

export function mockSendChat(message: string): ChatResponse {
  advanceSimulation();

  const normalized = message.toLowerCase();
  const pending = state.dishes.filter(
    (dish) => dish.status !== 'DELIVERED' && dish.status !== 'FAILED',
  ).length;
  const delivered = state.dishes.filter((dish) => dish.status === 'DELIVERED').length;

  if (normalized.includes('inventario') || normalized.includes('bodega')) {
    const lowest = [...INGREDIENTS].sort((a, b) => stockOf(a) - stockOf(b))[0];
    return {
      reply: lowest
        ? `En la bodega el ingrediente con menos existencias es ${lowest}, con ${stockOf(lowest)} unidades. El resto tiene inventario suficiente para seguir preparando.`
        : 'La bodega está completa.',
      toolsUsed: ['getInventory'],
    };
  }

  if (normalized.includes('lento') || normalized.includes('demora') || normalized.includes('tarda')) {
    const failed = state.purchases.filter((purchase) => purchase.status !== 'SUCCESS').length;
    return {
      reply: `Hay ${pending} platos en preparación y ${delivered} entregados. ${
        failed > 0
          ? `Parte de la demora viene de ${failed} compras en la plaza que no se concretaron al primer intento; el sistema las reintenta solo, sin que tengas que hacer nada.`
          : 'No hay esperas por compras: el ritmo depende solo de la capacidad de la cocina.'
      }`,
      toolsUsed: ['getOrdersSummary', 'getPurchaseHistory'],
    };
  }

  return {
    reply: `Puedo contarte sobre el inventario, los pedidos, las compras en la plaza y las recetas. Ahora mismo hay ${pending} platos en preparación y ${delivered} entregados. Si necesitas un dato que no tengo, te lo diré en vez de inventarlo.`,
    toolsUsed: ['getOrdersSummary'],
  };
}

/** Reinicia la demostración al estado inicial (5 unidades de cada ingrediente). */
export function mockReset(): void {
  state = createState();
}
