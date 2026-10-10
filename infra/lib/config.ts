/**
 * Configuración compartida por todos los stacks.
 *
 * Fuente de verdad: `.github/specs/free-lunch-journey.spec.md` §2 y `docs/ARCHITECTURE.md`.
 *
 * Nota deliberada: `infra/` NO importa `@restaurant/contracts`. El paquete se compila a
 * `dist/` y los 3 agentes trabajan en paralelo; acoplar el `cdk synth` al build de otro
 * paquete haría el despliegue frágil. Los valores aquí duplicados son literales cerrados
 * por el enunciado del reto (10 ingredientes, 8 eventos) y no cambian.
 */

/** Prefijo de todos los recursos físicos. */
export const APP_PREFIX = 'free-lunch';

/** `us-east-1`: menor latencia a recruitment.alegra.com (docs/DEPLOYMENT.md §1). */
export const DEFAULT_REGION = 'us-east-1';

/** Lista cerrada del enunciado. Debe coincidir con `packages/contracts/src/ingredients.ts`. */
export const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
] as const;
export type Ingredient = (typeof INGREDIENTS)[number];

/** RN-01: la bodega inicia con 5 unidades de cada ingrediente. */
export const INITIAL_STOCK_PER_INGREDIENT = 5;

/** Los 8 eventos de dominio (spec §2 "Contratos de Eventos"). */
export const EVENT_TYPES = [
  'OrderPlaced', 'DishCreated', 'IngredientsReserved', 'IngredientsShortage',
  'IngredientsPurchased', 'PurchaseFailed', 'DishDelivered', 'DishFailed',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const SERVICE_NAMES = ['orders', 'kitchen', 'warehouse', 'market', 'ai-insights'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

/** Una tabla por microservicio + `idempotency` compartida solo-infra (ADR-0004). */
export const TABLE_NAMES = {
  orders: `${APP_PREFIX}-orders`,
  dishes: `${APP_PREFIX}-dishes`,
  inventory: `${APP_PREFIX}-inventory`,
  purchases: `${APP_PREFIX}-purchases`,
  idempotency: `${APP_PREFIX}-idempotency`,
} as const;

/** Nombres de los GSIs. Cada uno está justificado en `data-stack.ts`. */
export const INDEX_NAMES = {
  ordersByIdempotencyKey: 'byIdempotencyKey',
  ordersByCreatedAt: 'byCreatedAt',
  dishesByOrder: 'byOrder',
  dishesByStatus: 'byStatus',
  purchasesByIngredient: 'byIngredient',
} as const;

/** Topic SNS FIFO único de fan-out (ADR-0002). */
export const TOPIC_NAME = 'restaurant-events.fifo';

/** TTL de la tabla de idempotencia: 24 h (spec §2). */
export const IDEMPOTENCY_TTL_ATTRIBUTE = 'expiresAt';

/** Toda cola tiene DLQ con `maxReceiveCount: 3` (regla de backend.md). */
export const DLQ_MAX_RECEIVE_COUNT = 3;

/** Guardrail de costo: el default de CloudWatch Logs es "para siempre". */
export const LOG_RETENTION_DAYS = 7;

/** Guardrail de costo: alerta de presupuesto en USD 1.00 (docs/DEPLOYMENT.md §5). */
export const BUDGET_LIMIT_USD = 1;

export type QueueKey =
  | 'dishLifecycle'
  | 'ingredientReservation'
  | 'ingredientPurchase'
  | 'orderProgress';

export interface QueueSpec {
  /** Clave de programación. */
  readonly key: QueueKey;
  /** Nombre físico (SQS FIFO exige sufijo `.fifo`). */
  readonly name: string;
  /** Único servicio autorizado a consumirla. */
  readonly consumer: ServiceName;
  /** Filtro de suscripción SNS: solo estos `eventType` llegan a la cola. */
  readonly eventTypes: readonly EventType[];
  /**
   * `MessageGroupId` que el productor debe usar. Es DISEÑO, no configuración:
   * determina el grado de paralelismo y el single-flight (ADR-0002).
   */
  readonly messageGroupId: string;
  /** Efecto buscado con ese `MessageGroupId`. */
  readonly rationale: string;
  /** Concurrencia máxima del event source (tope duro del fan-out). */
  readonly maxConcurrency: number;
}

/**
 * 4 colas, una por servicio consumidor. `ai-insights` no consume eventos (solo lectura).
 *
 * | Cola                     | MessageGroupId | Efecto                                        |
 * |--------------------------|----------------|-----------------------------------------------|
 * | dish-lifecycle           | dishId         | Paralelismo alto: tantos grupos como platos   |
 * | ingredient-reservation   | dishId         | Reservas de platos distintos no se serializan |
 * | ingredient-purchase      | ingredient     | Máx. 1 compra concurrente por ingrediente     |
 * | order-progress           | orderId        | Contadores de la orden sin pisarse            |
 */
export const QUEUE_SPECS: readonly QueueSpec[] = [
  {
    key: 'dishLifecycle',
    name: 'dish-lifecycle.fifo',
    consumer: 'kitchen',
    eventTypes: ['OrderPlaced', 'IngredientsReserved', 'IngredientsShortage'],
    messageGroupId: 'dishId (orderId para OrderPlaced, que aún no tiene plato)',
    rationale: 'Paralelismo alto: un grupo por plato permite tantos consumidores como platos.',
    maxConcurrency: 10,
  },
  {
    key: 'ingredientReservation',
    name: 'ingredient-reservation.fifo',
    consumer: 'warehouse',
    eventTypes: ['DishCreated', 'IngredientsPurchased', 'PurchaseFailed', 'DishFailed'],
    messageGroupId: 'dishId | ingredient',
    rationale:
      'Las reservas de platos distintos corren en paralelo; la correctitud del stock NO ' +
      'depende del orden sino de ConditionExpression (ADR-0004).',
    maxConcurrency: 20,
  },
  {
    key: 'ingredientPurchase',
    name: 'ingredient-purchase.fifo',
    consumer: 'market',
    eventTypes: ['IngredientsShortage'],
    messageGroupId: 'ingredient',
    rationale:
      'ANTI THUNDERING-HERD (CRITERIO-2.7): SQS FIFO entrega un solo mensaje en vuelo por ' +
      'grupo, así 50 faltantes de "tomato" producen UNA compra concurrente, no 50.',
    maxConcurrency: 10,
  },
  {
    key: 'orderProgress',
    name: 'order-progress.fifo',
    consumer: 'orders',
    eventTypes: ['DishDelivered', 'DishFailed'],
    messageGroupId: 'orderId',
    rationale: 'Los contadores deliveredCount/failedCount de una misma orden no se pisan.',
    maxConcurrency: 10,
  },
];

/** `reservedConcurrency` por función: un bucle infinito no puede vaciar el free tier. */
export const RESERVED_CONCURRENCY: Record<ServiceName, number> = {
  orders: 20,
  kitchen: 10,
  warehouse: 20,
  market: 10,
  'ai-insights': 5,
};
