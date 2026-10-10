// ---------------------------------------------------------------------------
// SMOKE — 1 VU, 1 iteración. Valida el contrato HTTP antes de gastar free tier.
// Es la línea base obligatoria del pipeline (CoE) y la puerta de entrada de los
// demás escenarios: si el smoke falla, no se lanza nada más.
//
// Cubre: CRITERIO-1.1 (202 < 500 ms), 1.2 (400), 1.3 (idempotencia), 3.1 (5 bloques).
// Coste: ~15 invocaciones de Lambda y 1 plato. Despreciable.
//
//   k6 run -e BASE_URL=http://localhost:3001 -e MARKET_MODE=stub load/scenarios/smoke.js
// ---------------------------------------------------------------------------
import http from 'k6/http';
import { check } from 'k6';
import {
  API, createOrder, createInvalidOrder, getDashboard, requireStubMode, resetDemo,
  assertInitialInventory, uuid,
} from '../lib/common.js';

export const options = {
  scenarios: { smoke: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '2m' } },
  thresholds: {
    checks: ['rate==1'],
    'http_req_duration{ep:create_order}': ['p(95)<500'], // CRITERIO-1.1
    'http_req_duration{ep:dashboard}': ['p(95)<800'],
  },
};

export function setup() {
  requireStubMode(); // el plato de prueba podría disparar una compra
  resetDemo();
  assertInitialInventory();
  // Calentamiento: el cold start no es lo que mide CRITERIO-1.1.
  createInvalidOrder({ phase: 'warmup' });
  createInvalidOrder({ phase: 'warmup' });
}

export default function () {
  // --- CRITERIO-1.1: 202 + cuerpo
  const key = uuid();
  const created = createOrder(1, key);
  check(created, {
    '1.1 responde 202': (r) => r.status === 202,
    '1.1 cuerpo { orderId, status: PENDING, quantity }': (r) => {
      const b = r.json();
      return !!b.orderId && b.status === 'PENDING' && b.quantity === 1;
    },
    '1.1 en menos de 500 ms': (r) => r.timings.duration < 500,
  });

  // --- CRITERIO-1.3: misma clave => 200 y mismo orderId
  const replay = createOrder(1, key);
  check(replay, {
    '1.3 repetición responde 200': (r) => r.status === 200,
    '1.3 mismo orderId': (r) => r.json('orderId') === created.json('orderId'),
  });

  // --- CRITERIO-1.2: cantidades fuera de rango y clave ausente
  for (const bad of [0, -3, 1.5, 501]) {
    const r = http.post(`${API}/orders`, JSON.stringify({ quantity: bad }), {
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uuid() },
      tags: { ep: 'create_order_invalid' },
      responseCallback: http.expectedStatuses(400),
    });
    check(r, {
      [`1.2 quantity=${bad} -> 400 INVALID_QUANTITY`]: (res) =>
        res.status === 400 && res.json('error.code') === 'INVALID_QUANTITY',
    });
  }
  const noKey = http.post(`${API}/orders`, JSON.stringify({ quantity: 1 }), {
    headers: { 'Content-Type': 'application/json' },
    tags: { ep: 'create_order_invalid' },
    responseCallback: http.expectedStatuses(400),
  });
  check(noKey, { '1.2 sin Idempotency-Key -> 400': (r) => r.status === 400 });

  // --- CRITERIO-3.1: los cinco bloques
  const dash = getDashboard();
  check(dash, {
    '3.1 dashboard 200': (r) => r.status === 200,
    '3.1 inventario con 10 ingredientes': (r) => r.json('inventory').length === 10,
    '3.1 6 recetas': (r) => r.json('recipes').length === 6,
    '3.1 trae los 5 bloques': (r) => {
      const b = r.json();
      return ['inventory', 'dishesInProgress', 'recentOrders', 'recentPurchases', 'recipes'].every(
        (k) => Array.isArray(b[k]),
      );
    },
  });

  // --- CRITERIO-3.2 (ETag). Con la saga en marcha el estado puede cambiar entre las dos
  // lecturas, así que se acepta 304 (sin cambios) o 200 (cambió); lo que NO es válido es un error.
  const etag = dash.headers['Etag'] || dash.headers['ETag'] || dash.headers['etag'];
  check(dash, { '3.2 el dashboard expone ETag': () => !!etag });
  check(getDashboard(etag), { '3.2 If-None-Match => 304 o 200': (r) => r.status === 304 || r.status === 200 });
}
