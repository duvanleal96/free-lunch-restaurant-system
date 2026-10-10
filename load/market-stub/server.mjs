// ---------------------------------------------------------------------------
// Doble de la plaza de mercado de Alegra para pruebas de carga.
//
// POR QUÉ EXISTE: la plaza real (recruitment.alegra.com/api/farmers-market/buy)
// es un sistema de terceros. Una ráfaga de 500 platos produce cientos de compras;
// someter eso a un servicio ajeno es abuso. Este stub reproduce el contrato
//   GET /buy?ingredient=<x>  ->  200 { "quantitySold": n }
// con la latencia observada en la plaza real (0,34-0,68 s, ver
// AlegraMarketOptions.timeoutMs) y permite inyectar fallos.
//
// Sin dependencias (solo node:http). Dos modos de uso:
//   · Servidor local:   node load/market-stub/server.mjs            (PORT=4010)
//   · AWS Lambda (Function URL, payload v2): handler = server.handler
//
// Además de responder, MIDE: cuántas compras recibió por ingrediente y cuántas
// peticiones simultáneas vio como máximo para un mismo ingrediente. Si el
// single-flight por MessageGroupId funciona (CRITERIO-2.7), ese máximo es 1.
// (Esa métrica solo es fiable en el servidor local: en Lambda cada contenedor
// tiene su propio estado.)
//
// Configuración (variables de entorno, ajustables en caliente con POST /__config):
//   STUB_LATENCY_MIN_MS=340   STUB_LATENCY_MAX_MS=680
//   STUB_PLAZA_STOCK=1000     unidades que la plaza tiene por ingrediente
//   STUB_MAX_SALE=5           máx. de unidades por venta (aleatorio 1..N)
//   STUB_ZERO_RATE=0.15       prob. de responder quantitySold: 0 (RN-08)
//   STUB_ERROR_RATE=0         prob. de responder 503 (CRITERIO-2.4)
//
// Rutas de control: GET /__stats · POST /__reset · POST /__config · GET /health
// ---------------------------------------------------------------------------
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
];

const env = (name, fallback) => {
  const parsed = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(parsed) ? parsed : fallback;
};

const config = {
  latencyMinMs: env('STUB_LATENCY_MIN_MS', 340),
  latencyMaxMs: env('STUB_LATENCY_MAX_MS', 680),
  plazaStock: env('STUB_PLAZA_STOCK', 1000),
  maxSale: env('STUB_MAX_SALE', 5),
  zeroRate: env('STUB_ZERO_RATE', 0.15),
  errorRate: env('STUB_ERROR_RATE', 0),
};

const perIngredient = (initial) => Object.fromEntries(INGREDIENTS.map((i) => [i, initial]));

const freshState = () => ({
  startedAt: new Date().toISOString(),
  stock: perIngredient(config.plazaStock),
  calls: perIngredient(0),
  sold: perIngredient(0),
  inFlight: perIngredient(0),
  maxInFlight: perIngredient(0),
  zeroResponses: 0,
  errorResponses: 0,
  invalidRequests: 0,
});

let state = freshState();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const between = (min, max) => min + Math.random() * Math.max(0, max - min);

const buy = async (ingredient) => {
  if (!INGREDIENTS.includes(ingredient)) {
    state.invalidRequests += 1;
    return { status: 400, body: { error: 'unknown ingredient' } };
  }

  state.calls[ingredient] += 1;
  state.inFlight[ingredient] += 1;
  state.maxInFlight[ingredient] = Math.max(state.maxInFlight[ingredient], state.inFlight[ingredient]);

  try {
    await sleep(between(config.latencyMinMs, config.latencyMaxMs));

    if (Math.random() < config.errorRate) {
      state.errorResponses += 1;
      return { status: 503, body: { error: 'simulated upstream failure' } };
    }
    if (state.stock[ingredient] <= 0 || Math.random() < config.zeroRate) {
      state.zeroResponses += 1;
      return { status: 200, body: { quantitySold: 0 } };
    }

    const quantitySold = Math.min(
      state.stock[ingredient],
      1 + Math.floor(Math.random() * config.maxSale),
    );
    state.stock[ingredient] -= quantitySold;
    state.sold[ingredient] += quantitySold;
    return { status: 200, body: { quantitySold } };
  } finally {
    state.inFlight[ingredient] -= 1;
  }
};

const stats = () => {
  const maxConcurrentPerIngredient = Math.max(...Object.values(state.maxInFlight));
  return {
    ...state,
    totalCalls: Object.values(state.calls).reduce((a, b) => a + b, 0),
    totalSold: Object.values(state.sold).reduce((a, b) => a + b, 0),
    // CRITERIO-2.7: debe ser <= 1. Mayor => el single-flight por ingrediente se rompió.
    maxConcurrentPerIngredient,
    singleFlightHolds: maxConcurrentPerIngredient <= 1,
    config,
  };
};

/** Enrutado común al servidor local y al handler de Lambda. */
const route = async (method, path, query, bodyText) => {
  const normalized = path.replace(/^\/api\/farmers-market/, '');

  if (method === 'GET' && normalized === '/buy') return buy(query.get('ingredient') ?? '');
  if (method === 'GET' && normalized === '/__stats') return { status: 200, body: stats() };
  if (method === 'POST' && normalized === '/__reset') {
    state = freshState();
    return { status: 200, body: { reset: true } };
  }
  if (method === 'POST' && normalized === '/__config') {
    const patch = bodyText ? JSON.parse(bodyText) : {};
    for (const key of Object.keys(config)) {
      if (typeof patch[key] === 'number') config[key] = patch[key];
    }
    return { status: 200, body: config };
  }
  if (method === 'GET' && normalized === '/health') return { status: 200, body: { ok: true } };
  return { status: 404, body: { error: 'not found' } };
};

// ---------------------------------------------------------------- AWS Lambda
export const handler = async (event) => {
  const params = new URLSearchParams(event.rawQueryString ?? '');
  const method = event.requestContext?.http?.method ?? 'GET';
  const result = await route(method, event.rawPath ?? '/', params, event.body ?? '');
  return {
    statusCode: result.status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(result.body),
  };
};

// ------------------------------------------------------------ Servidor local
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = env('PORT', 4010);
  http
    .createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://stub.local');
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        try {
          const result = await route(
            req.method ?? 'GET',
            url.pathname,
            url.searchParams,
            Buffer.concat(chunks).toString('utf8'),
          );
          res.writeHead(result.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(result.body));
        } catch (error) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: String(error) }));
        }
      });
    })
    .listen(port, '0.0.0.0', () => {
      console.log(`[market-stub] escuchando en :${port}  config=${JSON.stringify(config)}`);
    });
}
