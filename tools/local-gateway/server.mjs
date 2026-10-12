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

    const upstream = await fetch(target + INVOKE_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(30_000),
    });
    const result = await upstream.json();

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
