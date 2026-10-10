// ---------------------------------------------------------------------------
// STRESS — encontrar el punto de quiebre del INGRESO y validar degradación graceful.
//
// Pregunta que responde: "¿a qué tasa de peticiones empieza la API pública a
// rechazar o a degradarse, y lo hace de forma ordenada (429 / lentitud) o
// desordenada (5xx, datos corruptos)?"
//
// El cuello de botella ESPERADO no es DynamoDB sino `reservedConcurrency: 20` de la
// Lambda `orders` (infra/lib/config.ts): con ~80 ms por petición, 20 ejecuciones
// concurrentes sostienen ~250 req/s; por encima, Lambda responde 429 (throttle).
// Eso es degradación graceful: está diseñado para que un bucle no vacíe el free tier.
//
// Para no inundar la saga ni la plaza, el estrés se aplica SOLO sobre rutas baratas:
//   · read_stress    : GET /dashboard (lectura, sin efectos)
//   · ingress_stress : POST /orders con quantity=0  -> 400, NO persiste ni publica
//   · canary         : 1 pedido válido (qty=1) cada 10 s -> mide el SLA 202 < 500 ms
//                      mientras el resto presiona (único tráfico que toca la saga)
// El canario sí genera platos, por eso se exige MARKET_MODE=stub.
//
// Perfil (req/s):  local 100 -> 200 -> 300 -> 400 (5/5/10/10 min, patrón del skill)
//                  aws    20 -> 50 -> 100 -> 150  (2 min cada una; cap por coste)
// Parámetros: STAGES_RPS="100,200,300,400"  STAGE_MIN="5,5,10,10"  DRAIN_TIMEOUT_S=600
//
// Un fallo de threshold de latencia aquí NO es una regresión: es el hallazgo ("el SLA se
// rompe a X rps"). Lo que SÍ es regresión: 5xx > 1 %, inventario negativo, platos perdidos.
//
//   ./load/run.sh stress
// ---------------------------------------------------------------------------
import { check } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import {
  assertInitialInventory, createInvalidOrder, createOrder, getDashboard, getInventory, num, pick,
  requireStubMode, resetDemo, uuid,
} from '../lib/common.js';
import { drainAllOrders, inventoryNegative } from '../lib/drain.js';

const csv = (name, fallback) =>
  (__ENV[name] ? __ENV[name].split(',').map(Number) : fallback).filter(Number.isFinite);

const RPS = csv('STAGES_RPS', pick([100, 200, 300, 400], [20, 50, 100, 150]));
const MIN = csv('STAGE_MIN', pick([5, 5, 10, 10], [2, 2, 2, 2]));
const DRAIN_TIMEOUT_S = num('DRAIN_TIMEOUT_S', 600);

const status5xx = new Rate('status_5xx');
const throttled = new Counter('throttled_429');

const stagesFor = (share) => [
  { duration: '30s', target: 1 },
  ...RPS.map((rps, i) => ({
    duration: `${MIN[i] ?? 2}m`,
    target: Math.max(1, Math.round(rps * share)),
  })),
  { duration: '1m', target: 1 }, // enfriamiento: comprueba que se recupera
];

const totalMinutes = MIN.reduce((a, b) => a + b, 0) + 1.5;

export const options = {
  teardownTimeout: `${DRAIN_TIMEOUT_S + 60}s`,
  scenarios: {
    read_stress: {
      executor: 'ramping-arrival-rate',
      exec: 'read',
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: pick(1200, 400),
      stages: stagesFor(0.7),
    },
    ingress_stress: {
      executor: 'ramping-arrival-rate',
      exec: 'ingressInvalid',
      startRate: 1,
      timeUnit: '1s',
      preAllocatedVUs: 30,
      maxVUs: pick(600, 200),
      stages: stagesFor(0.3),
    },
    canary: {
      executor: 'constant-arrival-rate',
      exec: 'canaryOrder',
      rate: 6,
      timeUnit: '1m',
      duration: `${Math.ceil(totalMinutes)}m`,
      preAllocatedVUs: 2,
      maxVUs: 4,
    },
  },
  thresholds: {
    // Degradación graceful: se tolera 429, NUNCA 5xx.
    status_5xx: [{ threshold: 'rate<0.01', abortOnFail: true, delayAbortEval: '30s' }],
    // Mínimo aceptable del skill (objetivo 500 ms, mínimo 1000 ms) para el canario bajo estrés.
    'http_req_duration{ep:create_order}': ['p(95)<1000'],
    'http_req_failed{ep:create_order}': ['rate<0.01'],
    inventory_negative_observations: ['count==0'],
    dishes_lost: ['count==0'],
    orders_incomplete_at_end: ['count==0'],
    // `throttled_429` se REPORTA (cuántos 429 y a qué tasa), no se umbraliza.
  },
};

export function setup() {
  requireStubMode();
  resetDemo();
  assertInitialInventory();
  for (let i = 0; i < 5; i += 1) createInvalidOrder({ phase: 'warmup' });
}

const record = (res) => {
  status5xx.add(res.status >= 500);
  if (res.status === 429) throttled.add(1);
};

export function read() {
  const res = getDashboard(undefined, { phase: 'stress' });
  record(res);
  check(res, { 'dashboard 200 o 429': (r) => r.status === 200 || r.status === 429 });
}

export function ingressInvalid() {
  const res = createInvalidOrder({ phase: 'stress' });
  record(res);
  check(res, { 'rechazo 400 o 429': (r) => r.status === 400 || r.status === 429 });
}

export function canaryOrder() {
  const res = createOrder(1, uuid(), { phase: 'stress' });
  record(res);
  check(res, { 'canario 202': (r) => r.status === 202 });
  const inventory = getInventory();
  if (inventory) for (const item of inventory) if (item.quantity < 0) inventoryNegative.add(1);
}

export function teardown() {
  drainAllOrders(DRAIN_TIMEOUT_S);
}
