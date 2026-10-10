import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { etagMatches, weakEtag } from '../src/infrastructure/http/etag.js';
import {
  BodyParseError,
  header,
  method,
  parseBody,
  path,
  query,
  rawBody,
} from '../src/infrastructure/http/request.js';
import { errorResponse, json, noBody } from '../src/infrastructure/http/responses.js';
import { createRouter, type Route } from '../src/infrastructure/http/router.js';

const event = (overrides: Record<string, unknown> = {}): APIGatewayProxyEventV2 =>
  ({
    rawPath: '/api/v1/orders',
    headers: {},
    requestContext: { http: { method: 'GET' } },
    ...overrides,
  }) as unknown as APIGatewayProxyEventV2;

describe('request helpers', () => {
  it('reads headers case-insensitively', () => {
    // GIVEN un header con mayúsculas
    const e = event({ headers: { 'Idempotency-Key': 'abc' } });

    // WHEN se lee en minúsculas
    const value = header(e, 'idempotency-key');

    // THEN lo encuentra
    expect(value).toBe('abc');
  });

  it('returns undefined for a missing header', () => {
    // GIVEN un evento sin headers
    // WHEN se busca uno
    const value = header(event(), 'if-none-match');

    // THEN no existe
    expect(value).toBeUndefined();
  });

  it('reads a query string parameter', () => {
    // GIVEN limit=10
    const e = event({ queryStringParameters: { limit: '10' } });

    // WHEN se lee
    const value = query(e, 'limit');

    // THEN lo devuelve
    expect(value).toBe('10');
  });

  it('decodes a base64 encoded body', () => {
    // GIVEN un cuerpo en base64
    const e = event({
      body: Buffer.from('{"quantity":5}').toString('base64'),
      isBase64Encoded: true,
    });

    // WHEN se lee en crudo
    const body = rawBody(e);

    // THEN se decodifica
    expect(body).toBe('{"quantity":5}');
  });

  it('parses and validates a JSON body against a schema', () => {
    // GIVEN un cuerpo válido
    const e = event({ body: '{"quantity":5}' });

    // WHEN se parsea
    const parsed = parseBody(e, z.object({ quantity: z.number() }));

    // THEN devuelve el objeto tipado
    expect(parsed).toEqual({ quantity: 5 });
  });

  it('treats an empty body as an empty JSON object', () => {
    // GIVEN una petición sin cuerpo
    // WHEN se parsea con un esquema permisivo
    const parsed = parseBody(event(), z.object({}));

    // THEN no falla
    expect(parsed).toEqual({});
  });

  it('rejects a body that is not valid JSON with a BodyParseError', () => {
    // GIVEN JSON roto
    const e = event({ body: '{quantity' });

    // WHEN se parsea
    const parse = (): unknown => parseBody(e, z.object({}));

    // THEN se lanza un error de borde (400), no un 500
    expect(parse).toThrow(BodyParseError);
  });

  it('rejects a body that violates the schema with a BodyParseError', () => {
    // GIVEN un cuerpo con tipo equivocado
    const e = event({ body: '{"quantity":"cinco"}' });

    // WHEN se parsea
    const parse = (): unknown => parseBody(e, z.object({ quantity: z.number() }));

    // THEN se rechaza
    expect(parse).toThrow(BodyParseError);
  });

  it('defaults the method to GET and strips a trailing slash from the path', () => {
    // GIVEN un evento sin método y con barra final
    const e = event({ requestContext: undefined, rawPath: '/api/v1/orders/' });

    // WHEN se leen método y ruta
    const result = { method: method(e), path: path(e) };

    // THEN se normalizan
    expect(result).toEqual({ method: 'GET', path: '/api/v1/orders' });
  });
});

describe('createRouter', () => {
  const ok = (name: string) => async () => json(200, { name });
  const routes: readonly Route[] = [
    { method: 'POST', pattern: '/api/v1/orders', handler: ok('create') },
    {
      method: 'GET',
      pattern: '/api/v1/orders/{orderId}',
      handler: async (_event, match) => json(200, { id: match.params['orderId'] }),
    },
  ];
  const router = createRouter(routes, () => errorResponse(404, 'NOT_FOUND', 'no existe', 't-1'));

  it('dispatches to the route matching method and path', async () => {
    // GIVEN un POST a /orders
    const e = event({ requestContext: { http: { method: 'POST' } } });

    // WHEN se enruta
    const response = await router(e);

    // THEN responde el handler de creación
    expect(JSON.parse(response.body ?? '')).toEqual({ name: 'create' });
  });

  it('extracts and decodes dynamic path segments', async () => {
    // GIVEN un GET con un id codificado
    const e = event({ rawPath: '/api/v1/orders/abc%20123' });

    // WHEN se enruta
    const response = await router(e);

    // THEN el parámetro llega decodificado
    expect(JSON.parse(response.body ?? '')).toEqual({ id: 'abc 123' });
  });

  it('answers with the not-found response when no route matches', async () => {
    // GIVEN una ruta desconocida
    const e = event({ rawPath: '/api/v1/unknown' });

    // WHEN se enruta
    const response = await router(e);

    // THEN es un 404
    expect(response.statusCode).toBe(404);
  });

  it('does not match a route registered for another HTTP method', async () => {
    // GIVEN un DELETE sobre una ruta que solo admite GET y POST
    const e = event({ requestContext: { http: { method: 'DELETE' } } });

    // WHEN se enruta
    const response = await router(e);

    // THEN es un 404
    expect(response.statusCode).toBe(404);
  });

  it('does not match a dynamic segment that is empty', async () => {
    // GIVEN /orders// (id vacío)
    const e = event({ rawPath: '/api/v1/orders//' });

    // WHEN se enruta
    const response = await router(e);

    // THEN es un 404
    expect(response.statusCode).toBe(404);
  });
});

describe('responses', () => {
  it('serialises the body as JSON with a content type and no-store caching', () => {
    // GIVEN un cuerpo
    // WHEN se arma la respuesta
    const response = json(202, { ok: true });

    // THEN lleva los headers base
    expect(response.headers).toEqual({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
  });

  it('builds the uniform error shape { error: { code, message, traceId } }', () => {
    // GIVEN un error de cantidad inválida
    // WHEN se arma la respuesta de error
    const response = errorResponse(400, 'INVALID_QUANTITY', 'mal', 'trace-1');

    // THEN respeta el formato de la spec
    expect(JSON.parse(response.body ?? '')).toEqual({
      error: { code: 'INVALID_QUANTITY', message: 'mal', traceId: 'trace-1' },
    });
  });

  it('builds an empty-bodied response with extra headers', () => {
    // GIVEN un 304 con ETag
    // WHEN se arma
    const response = noBody(304, { etag: 'W/"x"' });

    // THEN no lleva cuerpo
    expect(response.body).toBe('');
  });
});

describe('etag helpers', () => {
  it('produces the same weak etag for equal content', () => {
    // GIVEN dos objetos iguales
    // WHEN se calcula el etag
    const same = weakEtag({ a: 1 }) === weakEtag({ a: 1 });

    // THEN coinciden
    expect(same).toBe(true);
  });

  it('produces a different etag when the content changes', () => {
    // GIVEN dos objetos distintos
    // WHEN se calcula el etag
    const same = weakEtag({ a: 1 }) === weakEtag({ a: 2 });

    // THEN difieren
    expect(same).toBe(false);
  });

  it('matches an If-None-Match header that lists the current etag among others', () => {
    // GIVEN un header con varios valores
    const etag = weakEtag({ a: 1 });

    // WHEN se compara
    const matches = etagMatches(`W/"otro", ${etag}`, etag);

    // THEN hay coincidencia
    expect(matches).toBe(true);
  });

  it('matches the wildcard', () => {
    // GIVEN If-None-Match: *
    // WHEN se compara
    const matches = etagMatches('*', weakEtag({ a: 1 }));

    // THEN coincide
    expect(matches).toBe(true);
  });

  it('does not match when the header is absent', () => {
    // GIVEN sin header
    // WHEN se compara
    const matches = etagMatches(undefined, weakEtag({ a: 1 }));

    // THEN no coincide
    expect(matches).toBe(false);
  });
});
