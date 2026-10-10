// ---------------------------------------------------------------------------
// MARKET-CONTRACT-CHECK — el ÚNICO script que toca la plaza REAL de Alegra.
//
// No es una prueba de carga: es una verificación de contrato de UNA sola vez para
// calibrar el stub (forma de la respuesta, latencia observada, distribución de
// quantitySold). Es un sistema de terceros que no nos pertenece:
//
//   · tope DURO de 6 peticiones (1 por ingrediente), secuenciales, 1 VU,
//     con 3 s de pausa entre ellas. No es parametrizable por encima de 10.
//   · exige CONSENTIMIENTO EXPLÍCITO: -e I_UNDERSTAND_THIS_HITS_THE_REAL_MARKET=yes
//   · jamás se invoca desde CI ni desde run.sh de forma automática.
//
//   k6 run -e I_UNDERSTAND_THIS_HITS_THE_REAL_MARKET=yes \
//          load/scenarios/market-contract-check.js
//
// Con los resultados, ajusta STUB_LATENCY_MIN_MS/MAX_MS, STUB_MAX_SALE y STUB_ZERO_RATE
// de load/market-stub/server.mjs. No repetirlo "para estar seguros".
// ---------------------------------------------------------------------------
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const BASE = (__ENV.MARKET_REAL_URL || 'https://recruitment.alegra.com/api/farmers-market').replace(/\/+$/, '');
const CALLS = Math.min(10, Number(__ENV.CALLS || 6)); // tope duro
const INGREDIENTS = ['tomato', 'lemon', 'potato', 'rice', 'ketchup', 'lettuce', 'onion', 'cheese', 'meat', 'chicken'];

const sold = new Trend('market_quantity_sold');

export const options = {
  scenarios: { contract: { executor: 'shared-iterations', vus: 1, iterations: CALLS, maxDuration: '2m' } },
  thresholds: { checks: ['rate==1'] },
};

export function setup() {
  if (__ENV.I_UNDERSTAND_THIS_HITS_THE_REAL_MARKET !== 'yes') {
    fail('ABORTADO: este script llama a la plaza REAL. Exige I_UNDERSTAND_THIS_HITS_THE_REAL_MARKET=yes.');
  }
}

export default function () {
  const ingredient = INGREDIENTS[__ITER % INGREDIENTS.length];
  const res = http.get(`${BASE}/buy?ingredient=${ingredient}`, {
    tags: { ep: 'real_market' },
    timeout: '5s',
  });
  check(res, {
    'plaza 200': (r) => r.status === 200,
    'cuerpo { quantitySold: entero >= 0 }': (r) => {
      const q = r.json('quantitySold');
      return Number.isInteger(q) && q >= 0;
    },
  });
  if (res.status === 200) sold.add(res.json('quantitySold'));
  console.log(`[plaza real] ${ingredient} -> ${res.status} ${res.body} (${res.timings.duration.toFixed(0)} ms)`);
  sleep(3);
}
