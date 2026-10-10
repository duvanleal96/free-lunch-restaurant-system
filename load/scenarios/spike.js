// ---------------------------------------------------------------------------
// SPIKE — pico abrupto de tráfico y recuperación.
//
// Preguntas que responde sobre ESTE sistema:
//   1. ¿Qué pasa con el cold start de Lambda cuando el tráfico pasa de 5 a SPIKE_RPS
//      en 30 s? (Lambda escala a ráfagas; los contenedores nuevos nacen fríos.)
//   2. ¿Se RECUPERA el SLA cuando el pico termina? (fase `recovery`)
//   3. CRITERIO-1.3 bajo concurrencia real: 5 "dobles clics" SIMULTÁNEOS con la misma
//      Idempotency-Key deben producir UNA sola orden. Es una hipótesis de riesgo
//      concreta (ver doc §7.3): entre `claim` y `create`, un segundo petición ve la clave
//      reclamada pero el pedido aún no visible, libera la clave del ganador y crea
//      una segunda orden. Esta prueba lo detecta si existe.
//
// Escenarios:
//   · reads_spike    : GET /dashboard, tasa 5 -> SPIKE_RPS en 30 s -> 5 rps (open model)
//   · double_click   : cada 0,5 s, 5 POST simultáneos con la MISMA clave (qty=1)
//
// Timeline (s):  0-60 base · 60-90 subida · 90-150 pico · 150-180 bajada · 180-480 recuperación
// Parámetros: SPIKE_RPS (local 800 | aws 60)  BASE_RPS=5  DRAIN_TIMEOUT_S=600
//
// Coste en AWS (SPIKE_RPS=60): ~ 6 k invocaciones de lectura + 120 pedidos de 1 plato.
// Subir SPIKE_RPS > ~200 en AWS choca con reservedConcurrency=20 (429) y con el free tier.
//
//   ./load/run.sh spike
// ---------------------------------------------------------------------------
import { check } from 'k6';
import http from 'k6/http';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
import {
  assertInitialInventory, createInvalidOrder, createOrderRequest, getDashboard, num, pick,
  requireStubMode, resetDemo, uuid,
} from '../lib/common.js';
import { drainAllOrders } from '../lib/drain.js';

const SPIKE_RPS = num('SPIKE_RPS', pick(800, 60));
const BASE_RPS = num('BASE_RPS', 5);
const DRAIN_TIMEOUT_S = num('DRAIN_TIMEOUT_S', 600);
const DOUBLE_CLICK_FANOUT = 5;

const duplicateOrders = new Counter('idempotency_violations'); // claves con >1 orderId
const doubleClickThrottled = new Counter('double_click_throttled');

export const options = {
  teardownTimeout: `${DRAIN_TIMEOUT_S + 60}s`,
  scenarios: {
    reads_spike: {
      executor: 'ramping-arrival-rate',
      exec: 'read',
      startRate: BASE_RPS,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: pick(1500, 300),
      stages: [
        { duration: '60s', target: BASE_RPS },
        { duration: '30s', target: SPIKE_RPS }, // "800 VUs en 30 s" del skill
        { duration: '60s', target: SPIKE_RPS },
        { duration: '30s', target: BASE_RPS },
        { duration: '300s', target: BASE_RPS }, // recuperación
      ],
    },
    double_click: {
      executor: 'constant-arrival-rate',
      exec: 'doubleClick',
      startTime: '60s',
      rate: 2,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 20,
      maxVUs: 60,
    },
  },
  thresholds: {
    // Base y recuperación: el SLA normal. Que `recovery` cumpla es la prueba de que el pico no dejó secuelas.
    'http_req_duration{ep:dashboard,phase:base}': ['p(95)<800'],
    'http_req_duration{ep:dashboard,phase:recovery}': ['p(95)<800'],
    // Pico: SLA relajado (propuesto, no está en la spec). Lo que importa es no devolver 5xx.
    'http_req_duration{ep:dashboard,phase:peak}': ['p(95)<2000'],
    'http_req_failed{ep:dashboard,phase:recovery}': ['rate<0.01'],
    // CRITERIO-1.1 también durante el pico, con 5 peticiones simultáneas por clave.
    'http_req_duration{ep:create_order}': ['p(95)<500'],
    // CRITERIO-1.3 bajo concurrencia: cero violaciones.
    idempotency_violations: ['count==0'],
    // Saga intacta tras el pico.
    inventory_negative_observations: ['count==0'],
    dishes_lost: ['count==0'],
    orders_incomplete_at_end: ['count==0'],
  },
};

export function setup() {
  requireStubMode();
  resetDemo();
  assertInitialInventory();
  for (let i = 0; i < 5; i += 1) createInvalidOrder({ phase: 'warmup' });
}

const phaseOf = () => {
  const t = exec.instance.currentTestRunDuration / 1000;
  if (t < 60) return 'base';
  if (t < 180) return 'peak'; // incluye subida y bajada: la latencia ahí es la del pico
  return 'recovery';
};

export function read() {
  const res = getDashboard(undefined, { phase: phaseOf() });
  check(res, { 'dashboard 200': (r) => r.status === 200 });
}

export function doubleClick() {
  const key = uuid();
  const responses = http.batch(
    Array.from({ length: DOUBLE_CLICK_FANOUT }, () => {
      const r = createOrderRequest(1, key, { phase: 'double_click' });
      return r;
    }),
  );

  const throttledCount = responses.filter((r) => r.status === 429).length;
  doubleClickThrottled.add(throttledCount);
  const answered = responses.filter((r) => r.status === 200 || r.status === 202);
  const ids = new Set(answered.map((r) => r.json('orderId')));

  const created = answered.filter((r) => r.status === 202).length;
  const sameId = ids.size <= 1;
  if (!sameId || created > 1) {
    duplicateOrders.add(1);
    console.error(
      `[1.3 VIOLADO] clave ${key}: ${created} respuestas 202 y ${ids.size} orderId distintos: ${[...ids].join(', ')}`,
    );
  }
  check(responses, {
    '1.3 todas las respuestas comparten orderId': () => sameId,
    '1.3 como máximo un 202': () => created <= 1,
  });
}

export function teardown() {
  drainAllOrders(DRAIN_TIMEOUT_S);
}
