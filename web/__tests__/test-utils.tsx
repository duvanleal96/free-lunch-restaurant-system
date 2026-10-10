import type { ReactNode } from 'react';
import { act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import {
  INGREDIENTS,
  RECIPES,
  type BriefingResponse,
  type DashboardResponse,
  type DishResponse,
  type OrderResponse,
  type PurchaseResponse,
} from '@restaurant/contracts';

/** Instante fijo: ningún test depende del reloj real. */
export const FIXED_ISO = '2026-10-09T15:00:00.000Z';

/** `retry: false` por defecto para que ningún test se cuelgue esperando reintentos. */
export function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

export function createWrapper(client: QueryClient = createTestQueryClient()) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

/** Promesa controlable desde el test: simula una petición "en vuelo". */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Avanza el reloj falso dentro de `act` para que React y TanStack Query se asienten. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/* ------------------------------ Fixtures ------------------------------ */

export function makeOrder(overrides: Partial<OrderResponse> = {}): OrderResponse {
  return {
    orderId: 'order-1',
    quantity: 50,
    status: 'IN_PROGRESS',
    deliveredCount: 12,
    failedCount: 0,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
    ...overrides,
  };
}

export function makeDish(overrides: Partial<DishResponse> = {}): DishResponse {
  return {
    dishId: 'dish-1',
    orderId: 'order-1',
    recipeId: 'classic-burger',
    status: 'PURCHASING',
    attempts: 1,
    deliveredAt: null,
    createdAt: FIXED_ISO,
    ...overrides,
  };
}

export function makePurchase(overrides: Partial<PurchaseResponse> = {}): PurchaseResponse {
  return {
    purchaseId: 'purchase-1',
    ingredient: 'tomato',
    quantityRequested: 3,
    quantitySold: 3,
    status: 'SUCCESS',
    attempt: 1,
    latencyMs: 420,
    createdAt: FIXED_ISO,
    ...overrides,
  };
}

/** Bodega completa: los 10 ingredientes con `quantity` unidades (RN-01: 5 al inicio). */
export function makeInventory(quantity = 5, overrides: Record<string, number> = {}) {
  return INGREDIENTS.map((ingredient) => ({
    ingredient,
    quantity: overrides[ingredient] ?? quantity,
    updatedAt: FIXED_ISO,
  }));
}

/** Estado inicial de la jornada (CRITERIO-3.4): nada pedido, bodega llena. */
export function makeEmptyDashboard(): DashboardResponse {
  return {
    inventory: makeInventory(5),
    dishesInProgress: [],
    recentOrders: [],
    recentPurchases: [],
    recipes: [...RECIPES],
    stats: { totalDelivered: 0, totalInProgress: 0, totalFailed: 0, p95DeliveryMs: 0 },
    generatedAt: FIXED_ISO,
  };
}

/** Jornada en curso: un pedido de 50 platos, 12 entregados y una compra en la plaza. */
export function makeBusyDashboard(): DashboardResponse {
  return {
    inventory: makeInventory(5, { tomato: 3, meat: 0 }),
    dishesInProgress: [makeDish()],
    recentOrders: [makeOrder()],
    recentPurchases: [makePurchase()],
    recipes: [...RECIPES],
    stats: { totalDelivered: 12, totalInProgress: 1, totalFailed: 0, p95DeliveryMs: 2300 },
    generatedAt: FIXED_ISO,
  };
}

export function makeBriefing(overrides: Partial<BriefingResponse> = {}): BriefingResponse {
  return {
    summary: 'La jornada va bien: 12 de 50 platos entregados.',
    bottleneck: { ingredient: 'tomato', criticality: 0.4, stock: 3, expectedDemand: 7.5 },
    recommendations: ['Vigila el tomate durante los próximos minutos.'],
    generatedAt: FIXED_ISO,
    cached: false,
    ...overrides,
  };
}
