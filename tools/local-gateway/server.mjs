#!/usr/bin/env node
/**
 * Pasarela HTTP de DESARROLLO (solo `docker compose`, jamás en producción).
 *
 * POR QUÉ EXISTE
 * Cada microservicio se empaqueta con la imagen oficial de Lambda, así que dentro del
 * contenedor corre el Runtime Interface Emulator: escucha en el 8080 y habla el
 * protocolo de invocación de Lambda, no REST. Sin esta pasarela, `docker compose up`
 * levanta el sistema pero no hay forma de ejercitarlo con `curl` ni de apuntarle el
 * tablero de Next.js.
 *
 * En AWS no hace falta: ahí son las Function URLs las que exponen el handler.
 *
 * SOBRE EL VETO A FRAMEWORKS HTTP
 * Usa `node:http` puro, que es exactamente lo que `.claude/rules/backend.md` autoriza
 * para el runtime local. Cero Express, cero Fastify.
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT ?? 3000);
const ORDERS = process.env.ORDERS_TARGET ?? 'http://orders:8080';
const AI = process.env.AI_TARGET ?? 'http://ai-insights:8080';
const INVOKE_PATH = '/2015-03-31/functions/function/invocations';

/** Construye el evento nativo que el handler espera (`APIGatewayProxyEventV2`). */
const toLambdaEvent = (req, rawPath, rawQueryString, body) => ({
  version: '2.0',
  routeKey: '$default',
  rawPath,
  rawQueryString,
  headers: Object.fromEntries(
    Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)]),
  ),
  requestContext: {
    http: {
      method: req.method,
      path: rawPath,
      protocol: 'HTTP/1.1',
      sourceIp: req.socket.remoteAddress ?? '127.0.0.1',
      userAgent: req.headers['user-agent'] ?? 'local-gateway',
    },
    requestId: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    stage: '$default',
    time: new Date().toISOString(),
    timeEpoch: Date.now(),
  },
  body: body.length > 0 ? body.toString('utf8') : undefined,
  isBase64Encoded: false,
});

/**
 * Serialización por destino.
 *
 * El Runtime Interface Emulator de Lambda es MONOINSTANCIA: ante dos invocaciones
 * concurrentes revienta con `panic: invalid memory address or nil pointer dereference`
 * y devuelve 502. Es una herramienta de desarrollo, no un runtime de producción.
 *
 * En AWS esto no existe —Lambda escala horizontalmente— pero en local colisionan el
 * polling del tablero cada 2 s, el servicio de IA pidiendo el dashboard y el poller
 * invocando consumers. Encolar por destino hace que el entorno local se comporte como
 * se espera, sin tocar una línea del código de producción.
 */
const queues = new Map();

const serialize = (target, task) => {
  const previous = queues.get(target) ?? Promise.resolve();
  const next = previous.then(task, task);
  // La cola no debe romperse si una tarea falla.
  queues.set(target, next.then(() => undefined, () => undefined));
  return next;
};

/** El emulador se recupera tras el panic, así que un reintento inmediato suele bastar. */
const invokeWithRetry = async (target, event, attempts = 3) => {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const upstream = await fetch(target + INVOKE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(event),
        signal: AbortSignal.timeout(30_000),
      });
      return await upstream.json();
    } catch (error) {
      lastError = error;
      if (attempt < attempts) await new Promise((r) => setTimeout(r, 120 * attempt));
    }
  }
  throw lastError;
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');

  // CORS: el tablero de Next.js corre en otro origen durante el desarrollo.
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,idempotency-key,if-none-match',
  };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }

  if (url.pathname === '/health') {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, orders: ORDERS, ai: AI }));
  }

  const target = url.pathname.startsWith('/api/v1/ai/') ? AI : ORDERS;

  try {
    const body = await readBody(req);
    const event = toLambdaEvent(req, url.pathname, url.search.replace(/^\?/, ''), body);

    const result = await serialize(target, () => invokeWithRetry(target, event));

    // Un error del propio runtime llega con esta forma, no como respuesta HTTP.
    if (result?.errorType) {
      res.writeHead(502, { ...cors, 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          error: { code: 'LAMBDA_ERROR', message: result.errorMessage, traceId: 'local' },
          errorType: result.errorType,
        }),
      );
    }

    res.writeHead(result.statusCode ?? 200, { ...cors, ...(result.headers ?? {}) });
    res.end(result.body ?? '');
  } catch (error) {
    res.writeHead(502, { ...cors, 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: {
          code: 'GATEWAY_ERROR',
          message: error instanceof Error ? error.message : String(error),
          traceId: 'local',
        },
      }),
    );
  }
});

server.listen(PORT, () => {
  console.log(`[local-gateway] escuchando en :${PORT}  ->  orders=${ORDERS}  ai=${AI}`);
});
