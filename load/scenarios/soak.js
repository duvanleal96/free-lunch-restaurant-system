// ---------------------------------------------------------------------------
// SOAK — resistencia: carga constante y moderada durante >= 120 min (CoE).
//
// Preguntas que responde sobre ESTE sistema (no hay memory leaks de servidor que
// cazar: son Lambdas efímeras; lo que sí puede degradarse con el tiempo es):
//   · deriva de latencia: ¿el p95 del último 15 % es peor que el del primero?
//     (thresholds por fase `early`/`late`; run.sh imprime el ratio con jq)
//   · estado que se acumula: tabla `idempotency` (TTL 24 h), historial de compras,
//     contadores `ADD` de las órdenes, GSIs `byStatus` con miles de ítems.
//   · el CIRCUIT BREAKER y el estado de módulo del contenedor `market` a lo largo de
//     muchos ciclos de compra (el breaker vive a nivel de módulo: CRITERIO-2.4).
//   · fugas lentas de mensajes: DLQ > 0 después de 2 h es la señal.
//   · el stock cicla: cada pedido consume más del stock de 5, así que la bodega vive
//     comprando al stub durante toda la prueba (régimen estacionario, no ráfaga).
//
// Perfil (defecto local | aws):
//   DASH_VUS=100 | 5       (lectores a 0,5 req/s cada uno: el dashboard del gerente)
//   ORDER_EVERY_S=60 | 180     ORDER_QTY=10 | 5       DURATION=2h
//
// COSTE EN AWS con los defectos (5 VUs, 2 h): ~18 k invocaciones de `orders` y
// ~40 pedidos x 5 platos. El long-polling de SQS de esas 2 h (~7,2 k req) lo causa
// tener los event sources ENCENDIDOS, no esta prueba. Cabe en el presupuesto.
// El soak de 100 VUs es SOLO para LOCAL: en AWS serían ~360 k invocaciones y ~USD 0,5+
// de lecturas DynamoDB, la mitad del presupuesto de USD 1.
//
//   ./load/run.sh soak
// ---------------------------------------------------------------------------
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
import {
  assertInitialInventory, createOrder, getDashboard, num, pick, requireStubMode, resetDemo, uuid,
} from '../lib/common.js';
import { drainAllOrders } from '../lib/drain.js';

const DASH_VUS = num('DASH_VUS', pick(100, 5));
const ORDER_EVERY_S = num('ORDER_EVERY_S', pick(60, 180));
const ORDER_QTY = num('ORDER_QTY', pick(10, 5));
const DURATION = __ENV.DURATION || '2h';
const DRAIN_TIMEOUT_S = num('DRAIN_TIMEOUT_S', 900);

const toSeconds = (d) => {
  const m = /^(\d+)(s|m|h)$/.exec(d);
  return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]];
};
const TOTAL_S = toSeconds(DURATION);
if (TOTAL_S < 7200 && __ENV.ALLOW_SHORT_SOAK !== 'yes') {
  throw new Error(
    'Soak < 120 min incumple qa-guidelines (CoE). Usa ALLOW_SHORT_SOAK=yes solo para ensayar el script.',
  );
}

const dashboardErrors = new Counter('dashboard_contract_errors');

export const options = {
  teardownTimeout: `${DRAIN_TIMEOUT_S + 60}s`,
  scenarios: {
    readers: { executor: 'constant-vus', exec: 'read', vus: DASH_VUS, duration: DURATION },
    managers: {
      executor: 'constant-arrival-rate',
      exec: 'placeOrder',
      rate: 1,
      timeUnit: `${ORDER_EVERY_S}s`,
      duration: DURATION,
      preAllocatedVUs: 2,
      maxVUs: 4,
    },
  },
  thresholds: {
    'http_req_duration{ep:create_order}': ['p(95)<500'],
    'http_req_failed{ep:create_order}': ['rate<0.01'],
    // Mismo SLA al principio y al final: la deriva se evalúa con thresholds por fase.
    'http_req_duration{ep:dashboard,phase:early}': ['p(95)<800'],
    'http_req_duration{ep:dashboard,phase:late}': ['p(95)<800'],
    'http_req_failed{ep:dashboard}': ['rate<0.01'],
    dashboard_contract_errors: ['count==0'],
    inventory_negative_observations: ['count==0'],
    dishes_lost: ['count==0'],
    dishes_failed: ['count==0'],
    orders_incomplete_at_end: ['count==0'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  requireStubMode();
  resetDemo();
  assertInitialInventory();
  for (let i = 0; i < 3; i += 1) getDashboard(undefined, { phase: 'warmup' });
}

/** `early` = primer 15 % de la prueba, `late` = último 15 %, el resto `mid`. */
const phaseOf = () => {
  const frac = exec.instance.currentTestRunDuration / 1000 / TOTAL_S;
  if (frac < 0.15) return 'early';
  if (frac > 0.85) return 'late';
  return 'mid';
};

let etag;

export function read() {
  const res = getDashboard(etag, { phase: phaseOf() });
  const ok = check(res, { 'dashboard 200/304': (r) => r.status === 200 || r.status === 304 });
  if (!ok) dashboardErrors.add(1);
  if (res.status === 200) etag = res.headers['Etag'] || res.headers['ETag'] || res.headers['etag'];
  sleep(2);
}

export function placeOrder() {
  const res = createOrder(ORDER_QTY, uuid(), { phase: phaseOf() });
  check(res, { 'pedido 202': (r) => r.status === 202 });
}

export function teardown() {
  drainAllOrders(DRAIN_TIMEOUT_S);
}
