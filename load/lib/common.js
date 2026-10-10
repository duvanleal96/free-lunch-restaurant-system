// ---------------------------------------------------------------------------
// Utilidades compartidas por los escenarios k6 de Free Lunch.
//
// Variables de entorno (todas opcionales salvo que se indique):
//   BASE_URL      API pública de `orders`.  Local: http://localhost:3001
//                 AWS: la Function URL (output `OrdersApiUrl` del CDK)
//   PROFILE       local | aws. Se deduce de BASE_URL; fuerza los perfiles de
//                 carga (el de aws es deliberadamente pequeño: docs/DEPLOYMENT.md)
//   MARKET_MODE   DEBE valer `stub` en todo escenario que pueda provocar compras.
//                 Es la declaración explícita de que la plaza de Alegra NO está
//                 conectada. `load/run.sh` lo verifica de verdad (preflight).
//   ALLOW_RESET   `yes` para permitir POST /admin/reset contra un despliegue real
// ---------------------------------------------------------------------------
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3001').replace(/\/+$/, '');
export const API = `${BASE_URL}/api/v1`;
export const IS_LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|host\.docker\.internal)(:|\/|$)/.test(BASE_URL);
export const PROFILE = __ENV.PROFILE || (IS_LOCAL ? 'local' : 'aws');

export const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
];

/** Lee un número de __ENV con valor por defecto. */
export const num = (name, fallback) => {
  const raw = __ENV[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
};

/** Elige el valor según el perfil: `pick(100, 20)` => 100 en local, 20 en aws. */
export const pick = (local, aws) => (PROFILE === 'local' ? local : aws);

/**
 * Guardia de la plaza de mercado. Todo escenario que pueda generar compras llama
 * a esto en `setup()`. No puede VERIFICAR a dónde apunta el servicio `market`
 * (k6 no ve su entorno): eso lo hace `load/run.sh`. Aquí se exige la declaración
 * explícita para que nadie lance el escenario por accidente con `k6 run` a pelo.
 */
export const requireStubMode = () => {
  if (__ENV.MARKET_MODE !== 'stub') {
    fail(
      'ABORTADO: este escenario puede disparar cientos de compras en la plaza. ' +
        'La plaza real (recruitment.alegra.com) es un sistema de terceros y NO se ' +
        'somete a carga. Apunta el servicio market al stub (load/market-stub) y lanza ' +
        'con `./load/run.sh <escenario>`, que lo verifica, o exporta MARKET_MODE=stub ' +
        'bajo tu responsabilidad.',
    );
  }
};

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** UUID v4 sin dependencias remotas (las pruebas deben correr sin internet). */
export const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

/** Descriptor de POST /orders, utilizable con `http.batch` (ráfaga simultánea). */
export const createOrderRequest = (quantity, key, tags = {}) => ({
  method: 'POST',
  url: `${API}/orders`,
  body: JSON.stringify({ quantity }),
  params: {
    headers: { ...JSON_HEADERS, 'Idempotency-Key': key },
    tags: { ep: 'create_order', ...tags },
    responseCallback: http.expectedStatuses(200, 202),
  },
});

export const createOrder = (quantity, key, tags = {}) => {
  const r = createOrderRequest(quantity, key, tags);
  return http.post(r.url, r.body, r.params);
};

/** POST inválido (quantity 0): 400, NO persiste ni publica nada (CRITERIO-1.2). */
export const createInvalidOrder = (tags = {}) =>
  http.post(`${API}/orders`, JSON.stringify({ quantity: 0 }), {
    headers: { ...JSON_HEADERS, 'Idempotency-Key': uuid() },
    tags: { ep: 'create_order_invalid', ...tags },
    responseCallback: http.expectedStatuses(400),
  });

export const getDashboard = (etag, tags = {}) =>
  http.get(`${API}/dashboard`, {
    headers: etag ? { 'If-None-Match': etag } : {},
    tags: { ep: 'dashboard', ...tags },
    responseCallback: http.expectedStatuses(200, 304),
  });

export const getInventory = () => {
  const res = http.get(`${API}/inventory`, { tags: { ep: 'inventory' } });
  return res.status === 200 ? res.json('items') : null;
};

export const listOrders = (limit = 50) => {
  const res = http.get(`${API}/orders?limit=${limit}`, { tags: { ep: 'list_orders' } });
  return res.status === 200 ? res.json('items') : null;
};

export const getOrder = (orderId) => {
  const res = http.get(`${API}/orders/${orderId}`, { tags: { ep: 'get_order' } });
  return res.status === 200 ? res.json() : null;
};

/** Devuelve el inventario a 5 por ingrediente (RN-01). Protegido contra uso accidental en AWS. */
export const resetDemo = () => {
  if (!IS_LOCAL && __ENV.ALLOW_RESET !== 'yes') {
    fail('ABORTADO: POST /admin/reset contra un despliegue real exige ALLOW_RESET=yes.');
  }
  const res = http.post(`${API}/admin/reset`, null, { tags: { ep: 'admin_reset' } });
  if (!check(res, { 'reset 200': (r) => r.status === 200 })) {
    fail(`reset falló: ${res.status} ${res.body}`);
  }
};

/** Verifica el estado inicial exigido por RN-01: 10 ingredientes x 5 unidades. */
export const assertInitialInventory = () => {
  const items = getInventory();
  if (!items || items.length !== INGREDIENTS.length) {
    fail(`Inventario inesperado tras el reset: ${JSON.stringify(items)}`);
  }
  const wrong = items.filter((i) => i.quantity !== 5);
  if (wrong.length > 0) {
    fail(
      'Estado inicial inválido (RN-01). Quedan restos de una ejecución anterior; ' +
        `espera a que las colas estén vacías y repite el reset: ${JSON.stringify(wrong)}`,
    );
  }
};
