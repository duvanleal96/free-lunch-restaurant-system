// ---------------------------------------------------------------------------
// LOAD — comportamiento bajo la carga ESPERADA de la jornada.
//
// Pregunta que responde: "con N gerentes mirando el dashboard (refresco cada 2 s,
// CRITERIO-3.2) y pedidos entrando a ritmo normal, ¿se sostiene el SLA de ingreso
// (CRITERIO-1.1) y el sistema drena sin dejar platos atrás?"
//
// Perfil (patrón k6 del skill): rampa 2 min -> meseta -> bajada 2 min.
//   · dashboard_pollers : VUs que hacen GET /dashboard cada 2 s (como el frontend)
//   · managers          : pedidos de ORDER_QTY platos a ORDER_RATE_PER_MIN por minuto
// Al terminar, teardown() espera a que todos los pedidos lleguen a estado terminal.
//
// Parámetros (defecto local | aws):
//   DASH_VUS=100 | 50      HOLD=15m | 10m
//   ORDER_RATE_PER_MIN=2 | 1      ORDER_QTY=10 | 10      DRAIN_TIMEOUT_S=900
//
// Coste en AWS con los defectos (50 VUs x 0,5 req/s x ~14 min + 10 pedidos x 10 platos):
//   ~21 k invocaciones de `orders` (2 % de 1 M) y ~35-45 k req SQS (ver doc §6)
//
//   ./load/run.sh load            (recomendado: preflight + observador de colas)
// ---------------------------------------------------------------------------
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import {
  assertInitialInventory, createOrder, getDashboard, num, pick, requireStubMode, resetDemo, uuid,
} from '../lib/common.js';
import { drainAllOrders } from '../lib/drain.js';

const DASH_VUS = num('DASH_VUS', pick(100, 50));
const HOLD = __ENV.HOLD || pick('15m', '10m');
const RATE = num('ORDER_RATE_PER_MIN', pick(2, 1));
const QTY = num('ORDER_QTY', 10);
const DRAIN_TIMEOUT_S = num('DRAIN_TIMEOUT_S', 900);
const RAMP = '2m';

const dashboardErrors = new Counter('dashboard_contract_errors');

const toSeconds = (d) => {
  const m = /^(\d+)(s|m|h)$/.exec(d);
  return Number(m[1]) * { s: 1, m: 60, h: 3600 }[m[2]];
};
const TOTAL_S = toSeconds(RAMP) * 2 + toSeconds(HOLD);

export const options = {
  teardownTimeout: `${DRAIN_TIMEOUT_S + 60}s`,
  scenarios: {
    dashboard_pollers: {
      executor: 'ramping-vus',
      exec: 'poll',
      startVUs: 0,
      stages: [
        { duration: RAMP, target: DASH_VUS },
        { duration: HOLD, target: DASH_VUS },
        { duration: RAMP, target: 0 },
      ],
      gracefulRampDown: '30s',
    },
    managers: {
      executor: 'constant-arrival-rate',
      exec: 'placeOrder',
      rate: RATE,
      timeUnit: '1m',
      duration: `${TOTAL_S}s`,
      preAllocatedVUs: 2,
      maxVUs: 5,
    },
  },
  thresholds: {
    // --- SLAs derivados de la spec ------------------------------------------------
    // CRITERIO-1.1 (202 < 500 ms) y PLANNING §8 (p95 de ingreso < 500 ms).
    'http_req_duration{ep:create_order}': ['p(95)<500'],
    // Propuesto, NO está en la spec: el frontend refresca cada 2 s (CRITERIO-3.2), así que
    // un p95 > 800 ms deja al gerente viendo datos de hace más de un ciclo.
    'http_req_duration{ep:dashboard}': ['p(95)<800'],
    // Estándar CoE: < 1 % de errores. Los 429 (throttle) también cuentan como fallo:
    // a carga NORMAL no puede haberlos.
    'http_req_failed{ep:create_order}': ['rate<0.01'],
    'http_req_failed{ep:dashboard}': ['rate<0.01'],
    // --- Invariantes de la saga (PLANNING §8) ---------------------------------------
    dashboard_contract_errors: ['count==0'],
    inventory_negative_observations: ['count==0'], // RN-06
    dishes_lost: ['count==0'],
    dishes_failed: ['count==0'], // RN-08: la falta de stock nunca falla un plato
    orders_incomplete_at_end: ['count==0'],
    checks: ['rate>0.99'],
  },
};

export function setup() {
  requireStubMode();
  resetDemo();
  assertInitialInventory();
  // Calentar contenedores de Lambda: el cold start no se mide aquí (se mide en spike).
  for (let i = 0; i < 3; i += 1) getDashboard(undefined, { phase: 'warmup' });
}

// Estado por VU: cada VU conserva el ETag de su última lectura, como el navegador.
let etag;

export function poll() {
  const res = getDashboard(etag);
  const ok = check(res, { 'dashboard 200/304': (r) => r.status === 200 || r.status === 304 });
  if (!ok) dashboardErrors.add(1);
  if (res.status === 200) {
    etag = res.headers['Etag'] || res.headers['ETag'] || res.headers['etag'];
    const body = res.json();
    if (body.inventory.length !== 10 || body.recipes.length !== 6) dashboardErrors.add(1);
  }
  sleep(2); // CRITERIO-3.2: refresco cada 2 s
}

export function placeOrder() {
  const res = createOrder(QTY, uuid());
  check(res, {
    'pedido 202': (r) => r.status === 202,
    'pedido PENDING': (r) => r.json('status') === 'PENDING',
  });
}

export function teardown() {
  drainAllOrders(DRAIN_TIMEOUT_S);
}
