// ---------------------------------------------------------------------------
// BURST-500 — EL escenario que importa (spec CRITERIO-2.5/2.7, PLANNING §8).
//
// 500 platos en ráfaga, bodega con 5 unidades por ingrediente (RN-01).
//   Demanda: ~4,5 unidades por plato x 500 = ~2.250 unidades.  Stock: 50.
//   => ~97 % de los platos NO puede reservar al primer intento. Todo el sistema
//      se ejercita a la vez: contención de las 10 filas de `inventory`, reintentos de
//      `DishCreated`, avalancha de `IngredientsShortage`, single-flight contra la plaza
//      y el `maxReceiveCount: 3` de las DLQ.
//
// QUÉ DEBE DETECTAR (ver doc §7):
//   A. TransactionConflict no manejado en warehouse: 20 reservas concurrentes sobre 10 filas
//      producen `TransactionCanceledException` con `[TransactionConflict]` (NO
//      ConditionalCheckFailed). `reserve()` hace `throw error` -> el consumer falla ->
//      SQS reentrega tras 6x timeout y cuenta contra maxReceiveCount=3 -> DLQ.
//      Firma en ESTE script:  `stalls > 0`  o  `dishes_lost > 0`  o  `orders_incomplete > 0`.
//      Firma en el sistema (run.sh): DLQ `ingredient-reservation` > 0, y en logs
//      `event_handler_failed` con "TransactionConflict".
//      Variante peor: la misma excepción en `IngredientsPurchased` (restock) pierde una COMPRA
//      ya pagada a la plaza: el stock no se repone y la DLQ se la traga.
//   B. Un OrderPlaced de 500 platos en un solo mensaje (SHAPE=single): ¿cabe el fan-out de
//      500 DishCreated en el timeout del consumer de kitchen?
//   C. Single-flight: el stub mide el máximo de peticiones simultáneas por ingrediente (debe ser 1).
//   D. Inventario jamás negativo y 0 platos perdidos (criterios de PLANNING §8).
//
// SHAPE (qué es "500 platos en ráfaga"; ejecutar ambas, con reset entre medias):
//   single (defecto)  1 pedido de quantity=500 (el máximo permitido, CRITERIO-1.2)
//   many              ORDERS_MANY pedidos (defecto 50, máx 50) de QTY_EACH (defecto 10) en tandas de
//                     INGRESS_CONCURRENCY (defecto 15 < reservedConcurrency 20 de orders)
//
// Otros parámetros:
//   DRAIN_TIMEOUT_S=900  tope de espera. DEBE superar 3 x visibilityTimeout (~540 s con
//                        consumerTimeout=30 s) o una DLQ tardía pasaría desapercibida.
//   DRAIN_BUDGET_S=600   presupuesto de drenaje (PROPUESTO: la spec no fija SLA de extremo a extremo)
//   STALL_S=240          sin progreso durante este tiempo => `stalls` (firma de DLQ/bloqueo)
//   POLL_S=2 (local) | 5 (aws)    STUB_URL=http://localhost:4010 (solo local: stats del stub)
//
// COSTE EN AWS: ver doc §6. Estimación 40-80 k req SQS y 12-30 k invocaciones. Una ejecución.
//
//   ./load/run.sh burst-500
// ---------------------------------------------------------------------------
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import {
  API, assertInitialInventory, createInvalidOrder, createOrderRequest, getInventory, getOrder,
  listOrders, num, pick, requireStubMode, resetDemo, uuid,
} from '../lib/common.js';
import {
  dishesFailedTotal, dishesLostTotal, inventoryNegative, ordersIncomplete,
} from '../lib/drain.js';

const SHAPE = __ENV.SHAPE || 'single';
const ORDERS_MANY = Math.min(50, num('ORDERS_MANY', 50)); // /orders?limit máx 50
const QTY_EACH = num('QTY_EACH', 10);
const INGRESS_CONCURRENCY = num('INGRESS_CONCURRENCY', 15);
const DRAIN_TIMEOUT_S = num('DRAIN_TIMEOUT_S', 900);
const DRAIN_BUDGET_S = num('DRAIN_BUDGET_S', 600);
const STALL_S = num('STALL_S', 240);
const POLL_S = num('POLL_S', pick(2, 5));
const STUB_URL = (__ENV.STUB_URL || '').replace(/\/+$/, '');

const ingressThrottled = new Counter('ingress_throttled');
const stalls = new Counter('stalls');
const completionTime = new Trend('order_completion_ms', true);
const singleFlightViolations = new Counter('single_flight_violations');
const plazaCalls = new Counter('plaza_calls');
const plazaZeroResponses = new Counter('plaza_zero_responses');

export const options = {
  setupTimeout: '240s',
  teardownTimeout: '60s',
  scenarios: {
    drain_monitor: {
      executor: 'shared-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: `${DRAIN_TIMEOUT_S + 120}s`,
    },
  },
  thresholds: {
    // --- Ingreso: CRITERIO-1.1 y PLANNING §8 ----------------------------------------
    'http_req_duration{ep:create_order}': ['p(95)<500'],
    'http_req_failed{ep:create_order}': ['rate==0'],
    ingress_throttled: ['count==0'],
    // --- Invariantes de la saga: PLANNING §8 y CRITERIO-2.5 --------------------------
    inventory_negative_observations: ['count==0'], // 0 inventario negativo
    dishes_lost: ['count==0'], //                      0 platos perdidos
    dishes_failed: ['count==0'], //                    RN-08: la falta de stock NUNCA falla un plato
    orders_incomplete_at_end: ['count==0'],
    stalls: ['count==0'], //                           detector de DLQ / TransactionConflict
    single_flight_violations: ['count==0'], //         CRITERIO-2.7 (solo con STUB_URL)
    order_completion_ms: [`max<${DRAIN_BUDGET_S * 1000}`], // propuesto, ver DRAIN_BUDGET_S
  },
};

// ------------------------------------------------------------------- setup
export function setup() {
  requireStubMode();
  resetDemo();
  assertInitialInventory();

  if (STUB_URL) {
    const reset = http.post(`${STUB_URL}/__reset`, null, { tags: { ep: 'stub' } });
    if (reset.status !== 200) throw new Error(`El stub no responde en ${STUB_URL}: ${reset.status}`);
  }

  // Calentamiento: el cold start no es lo que mide CRITERIO-1.1. Peticiones inválidas (400): sin efectos.
  for (let i = 0; i < 2; i += 1) {
    http.batch(
      Array.from({ length: INGRESS_CONCURRENCY }, () => ({
        method: 'POST',
        url: `${API}/orders`,
        body: JSON.stringify({ quantity: 0 }),
        params: {
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() },
          tags: { ep: 'create_order_invalid', phase: 'warmup' },
          responseCallback: http.expectedStatuses(400),
        },
      })),
    );
  }
  createInvalidOrder({ phase: 'warmup' });

  // ---- LA RÁFAGA ----
  const t0 = Date.now();
  const orders = [];
  const plan = SHAPE === 'many' ? Array.from({ length: ORDERS_MANY }, () => QTY_EACH) : [500];

  for (let i = 0; i < plan.length; i += INGRESS_CONCURRENCY) {
    const chunk = plan.slice(i, i + INGRESS_CONCURRENCY);
    const responses = http.batch(chunk.map((q) => createOrderRequest(q, uuid(), { phase: 'burst' })));
    responses.forEach((res, idx) => {
      if (res.status === 429) ingressThrottled.add(1);
      check(res, {
        'ráfaga: 202 Accepted': (r) => r.status === 202,
        'ráfaga: 202 en menos de 500 ms': (r) => r.timings.duration < 500,
      });
      if (res.status === 202) orders.push({ orderId: res.json('orderId'), quantity: chunk[idx] });
    });
  }

  console.log(
    `[burst] SHAPE=${SHAPE} pedidos aceptados=${orders.length}/${plan.length} ` +
      `platos=${orders.reduce((a, o) => a + o.quantity, 0)}`,
  );
  return { orders, t0 };
}

// ----------------------------------------------------------- monitor de drenaje
/** Platos del pedido agrupados por estado: dónde se quedaron atascados. */
const histogram = (order) => {
  const detail = order ? getOrder(order.orderId) : null;
  const counts = {};
  for (const d of detail?.dishes ?? []) counts[d.status] = (counts[d.status] ?? 0) + 1;
  return counts;
};

export default function (data) {
  const ids = new Map(data.orders.map((o) => [o.orderId, o]));
  const done = new Set();
  const deadline = data.t0 + DRAIN_TIMEOUT_S * 1000;
  let lastSettled = -1;
  let lastProgressAt = Date.now();
  let latest = [];

  while (ids.size > 0 && Date.now() < deadline) {
    sleep(POLL_S);

    // RN-06 / PLANNING §8: el inventario NUNCA es negativo, ni un instante.
    const inventory = getInventory();
    if (inventory) for (const item of inventory) if (item.quantity < 0) inventoryNegative.add(1);

    latest = (listOrders(50) || latest).filter((o) => ids.has(o.orderId));
    let settled = 0;
    for (const o of latest) {
      settled += o.deliveredCount + o.failedCount;
      if (!done.has(o.orderId) && (o.status === 'COMPLETED' || o.status === 'PARTIALLY_FAILED')) {
        done.add(o.orderId);
        completionTime.add(Date.now() - data.t0);
      }
    }
    if (done.size === ids.size) break;

    if (settled !== lastSettled) {
      lastSettled = settled;
      lastProgressAt = Date.now();
    } else if (Date.now() - lastProgressAt > STALL_S * 1000) {
      stalls.add(1);
      const total = data.orders.reduce((a, o) => a + o.quantity, 0);
      console.error(
        `[STALL] sin progreso ${STALL_S}s con ${settled}/${total} platos resueltos. ` +
          'Sospecha: mensajes en la DLQ de ingredient-reservation (TransactionConflict no ' +
          `manejado). Platos por estado: ${JSON.stringify(histogram(data.orders[0]))}`,
      );
      break; // mensajes en DLQ no vuelven solos: esperar más no aporta
    }
  }

  // ---- Veredicto
  let lost = 0;
  for (const order of data.orders) {
    const seen = latest.find((o) => o.orderId === order.orderId);
    lost += seen ? Math.max(0, order.quantity - seen.deliveredCount - seen.failedCount) : order.quantity;
    dishesFailedTotal.add(seen ? seen.failedCount : 0);
  }
  dishesLostTotal.add(lost);
  ordersIncomplete.add(data.orders.length - done.size);

  const inventoryAtEnd = getInventory() || [];
  console.log(
    `[burst] terminados=${done.size}/${data.orders.length} platos_sin_entregar=${lost} ` +
      `tiempo=${((Date.now() - data.t0) / 1000).toFixed(0)}s inventario_final=` +
      JSON.stringify(Object.fromEntries(inventoryAtEnd.map((i) => [i.ingredient, i.quantity]))),
  );
  if (lost > 0) {
    console.error(`[burst] platos del primer pedido por estado: ${JSON.stringify(histogram(data.orders[0]))}`);
  }
}

// ----------------------------------------------------------- estadísticas del stub
export function teardown() {
  if (!STUB_URL) return;
  const res = http.get(`${STUB_URL}/__stats`, { tags: { ep: 'stub' } });
  if (res.status !== 200) return;
  const stats = res.json();
  plazaCalls.add(stats.totalCalls);
  plazaZeroResponses.add(stats.zeroResponses);
  if (!stats.singleFlightHolds) singleFlightViolations.add(1);
  console.log(
    `[plaza stub] llamadas=${stats.totalCalls} vendidas=${stats.totalSold} ` +
      `respuestas_cero=${stats.zeroResponses} errores=${stats.errorResponses} ` +
      `max_simultaneas_por_ingrediente=${stats.maxConcurrentPerIngredient}`,
  );
}
