import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { DashboardResponse } from '@restaurant/contracts';
import type { HttpResponse, RouteHandler } from '@restaurant/platform';
import {
  FixedClock,
  InMemoryEventBus,
  InMemoryIdempotencyStore,
  SequentialIdGenerator,
} from '@restaurant/platform/testing';
import { describe, expect, it } from 'vitest';
import { CreateOrderUseCase } from '../src/application/create-order.use-case.js';
import { GetOrderUseCase } from '../src/application/get-order.use-case.js';
import type { OrdersContainer } from '../src/infrastructure/composition.js';
import { toHttpError } from '../src/infrastructure/http/error-mapper.js';
import { createOrderRoute } from '../src/infrastructure/http/routes/create-order.handler.js';
import { getDashboardRoute } from '../src/infrastructure/http/routes/get-dashboard.handler.js';
import { getOrderRoute } from '../src/infrastructure/http/routes/get-order.handler.js';
import { InMemoryOrderRepository, orderSnapshot, silentLogger } from './support.js';

const request = (overrides: Record<string, unknown> = {}): APIGatewayProxyEventV2 =>
  ({
    rawPath: '/api/v1/orders',
    headers: {},
    requestContext: { http: { method: 'POST' } },
    ...overrides,
  }) as unknown as APIGatewayProxyEventV2;

/** Ejecuta una ruta y traduce errores como lo hace `api.handler.ts`. */
const call = async (
  route: RouteHandler,
  event: APIGatewayProxyEventV2,
  params: Record<string, string> = {},
): Promise<HttpResponse> => {
  try {
    return await route(event, { params });
  } catch (error) {
    return toHttpError(error, 'trace-1', silentLogger);
  }
};

const bodyOf = (response: HttpResponse): Record<string, unknown> =>
  JSON.parse(response.body ?? '{}') as Record<string, unknown>;

/**
 * `null` significa "omite el header". NO se puede usar `undefined` como centinela:
 * un parámetro con valor por defecto lo reemplaza, así que `postOrder(50, undefined)`
 * enviaba igualmente `key-1` y la rama de omisión quedaba inalcanzable.
 */
const postOrder = (quantity: unknown, key: string | null = 'key-1') =>
  request({
    body: JSON.stringify({ quantity }),
    headers: key === null ? {} : { 'Idempotency-Key': key },
  });

describe('POST /api/v1/orders', () => {
  const build = () => {
    const orders = new InMemoryOrderRepository();
    const bus = new InMemoryEventBus();
    const container = {
      createOrder: new CreateOrderUseCase(
        orders,
        new InMemoryIdempotencyStore(),
        bus,
        new FixedClock('2026-01-01T00:00:00.000Z'),
        new SequentialIdGenerator('cccccccc'),
        silentLogger,
      ),
    } as unknown as OrdersContainer;
    return { route: createOrderRoute(container), orders, bus };
  };

  it('answers 202 Accepted for a new order', async () => {
    // GIVEN un pedido válido de 50 platos
    const { route } = build();

    // WHEN el gerente presiona "Pedir platos"
    const response = await call(route, postOrder(50));

    // THEN la API responde 202
    expect(response.statusCode).toBe(202);
  });

  it('returns the order id, PENDING status and quantity', async () => {
    // GIVEN un pedido válido de 50 platos
    const { route } = build();

    // WHEN se envía
    const response = await call(route, postOrder(50));

    // THEN el cuerpo es { orderId, status: PENDING, quantity: 50 }
    expect(bodyOf(response)).toMatchObject({ status: 'PENDING', quantity: 50, orderId: expect.any(String) });
  });

  it('answers 200 instead of 202 for the second click with the same key', async () => {
    // GIVEN un pedido ya aceptado
    const { route } = build();
    await call(route, postOrder(50, 'double-click'));

    // WHEN llega el segundo clic con la misma Idempotency-Key
    const second = await call(route, postOrder(50, 'double-click'));

    // THEN responde 200
    expect(second.statusCode).toBe(200);
  });

  it('returns the same orderId on both clicks', async () => {
    // GIVEN dos clics con la misma clave
    const { route } = build();
    const first = await call(route, postOrder(50, 'double-click'));

    // WHEN llega el segundo
    const second = await call(route, postOrder(50, 'double-click'));

    // THEN comparten orderId
    expect(bodyOf(second)['orderId']).toBe(bodyOf(first)['orderId']);
  });

  it.each([0, -3, 2.5, 501])('answers 400 INVALID_QUANTITY for quantity %s', async (quantity) => {
    // GIVEN una cantidad fuera de rango
    const { route } = build();

    // WHEN se envía
    const response = await call(route, postOrder(quantity));

    // THEN 400 con el formato uniforme de error
    expect({ status: response.statusCode, error: bodyOf(response)['error'] }).toEqual({
      status: 400,
      error: { code: 'INVALID_QUANTITY', message: expect.any(String), traceId: 'trace-1' },
    });
  });

  it('creates no order and publishes no event on a 400', async () => {
    // GIVEN una cantidad inválida
    const { route, orders, bus } = build();

    // WHEN se envía
    await call(route, postOrder(0));

    // THEN no hay rastro
    expect({ orders: orders.orders.size, events: bus.published.length }).toEqual({ orders: 0, events: 0 });
  });

  it('answers 400 MISSING_IDEMPOTENCY_KEY without the header', async () => {
    // GIVEN una petición sin Idempotency-Key
    const { route } = build();

    // WHEN se envía
    const response = await call(route, postOrder(50, null));

    // THEN 400 con su código
    expect((bodyOf(response)['error'] as { code: string }).code).toBe('MISSING_IDEMPOTENCY_KEY');
  });

  it('answers 400 INVALID_BODY for a body that is not JSON', async () => {
    // GIVEN un cuerpo roto
    const { route } = build();

    // WHEN se envía
    const response = await call(route, request({ body: '{quantity', headers: { 'idempotency-key': 'k' } }));

    // THEN 400 INVALID_BODY
    expect((bodyOf(response)['error'] as { code: string }).code).toBe('INVALID_BODY');
  });

  it('never leaks an unexpected failure as anything but a generic 500', async () => {
    // GIVEN un caso de uso que revienta con un error técnico
    const container = {
      createOrder: { execute: () => Promise.reject(new Error('password=hunter2')) },
    } as unknown as OrdersContainer;

    // WHEN se envía un pedido
    const response = await call(createOrderRoute(container), postOrder(5));

    // THEN 500 INTERNAL_ERROR sin filtrar el mensaje interno
    expect({ status: response.statusCode, body: response.body }).toEqual({
      status: 500,
      body: expect.not.stringContaining('hunter2'),
    });
  });
});

describe('GET /api/v1/orders/{orderId}', () => {
  const build = async () => {
    const orders = new InMemoryOrderRepository();
    await orders.create(orderSnapshot());
    const container = {
      getOrder: new GetOrderUseCase(orders, {
        listByStatus: async () => [],
        listByOrder: async () => [],
        sampleDelivered: async () => [],
      }),
    } as unknown as OrdersContainer;
    return getOrderRoute(container);
  };

  it('answers 200 with the order and its dishes', async () => {
    // GIVEN un pedido existente
    const route = await build();

    // WHEN se consulta
    const response = await call(route, request({ requestContext: { http: { method: 'GET' } } }), {
      orderId: 'order-1',
    });

    // THEN 200 con dishes
    expect({ status: response.statusCode, dishes: bodyOf(response)['dishes'] }).toEqual({
      status: 200,
      dishes: [],
    });
  });

  it('answers 404 ORDER_NOT_FOUND for an unknown order', async () => {
    // GIVEN un id inexistente
    const route = await build();

    // WHEN se consulta
    const response = await call(route, request({ requestContext: { http: { method: 'GET' } } }), {
      orderId: 'missing',
    });

    // THEN 404 con su código
    expect({ status: response.statusCode, code: (bodyOf(response)['error'] as { code: string }).code }).toEqual({
      status: 404,
      code: 'ORDER_NOT_FOUND',
    });
  });
});

describe('GET /api/v1/dashboard', () => {
  const dashboard = (generatedAt: string, delivered = 0): DashboardResponse => ({
    inventory: [],
    dishesInProgress: [],
    recentOrders: [],
    recentPurchases: [],
    recipes: [],
    stats: { totalDelivered: delivered, totalInProgress: 0, totalFailed: 0, p95DeliveryMs: 0 },
    generatedAt,
  });

  const routeFor = (supply: () => DashboardResponse) =>
    getDashboardRoute({ getDashboard: { execute: async () => supply() } } as unknown as OrdersContainer);

  const get = (headers: Record<string, string> = {}) =>
    request({ rawPath: '/api/v1/dashboard', headers, requestContext: { http: { method: 'GET' } } });

  it('answers 200 with an ETag', async () => {
    // GIVEN un dashboard
    const route = routeFor(() => dashboard('2026-01-01T00:00:00.000Z'));

    // WHEN se consulta
    const response = await call(route, get());

    // THEN lleva ETag
    expect(response.headers?.['etag']).toMatch(/^W\//);
  });

  it('answers 304 when the manager already has the current data', async () => {
    // GIVEN un dashboard ya servido
    const route = routeFor(() => dashboard('2026-01-01T00:00:00.000Z'));
    const first = await call(route, get());

    // WHEN el polling reenvía If-None-Match con ese ETag
    const second = await call(route, get({ 'if-none-match': String(first.headers?.['etag']) }));

    // THEN 304 sin cuerpo
    expect({ status: second.statusCode, body: second.body }).toEqual({ status: 304, body: '' });
  });

  it('keeps the same ETag when only generatedAt changed', async () => {
    // GIVEN dos lecturas con la misma operación pero distinto instante
    const first = await call(routeFor(() => dashboard('2026-01-01T00:00:00.000Z')), get());
    const second = await call(routeFor(() => dashboard('2026-01-01T00:00:02.000Z')), get());

    // WHEN se comparan sus ETags
    const same = first.headers?.['etag'] === second.headers?.['etag'];

    // THEN coinciden: el polling de 2 s no transfiere el cuerpo si nada cambió
    expect(same).toBe(true);
  });

  it('changes the ETag when the operation changes', async () => {
    // GIVEN una lectura antes y otra después de entregar un plato
    const before = await call(routeFor(() => dashboard('2026-01-01T00:00:00.000Z', 0)), get());
    const after = await call(routeFor(() => dashboard('2026-01-01T00:00:00.000Z', 1)), get());

    // WHEN se comparan sus ETags
    const same = before.headers?.['etag'] === after.headers?.['etag'];

    // THEN difieren
    expect(same).toBe(false);
  });
});
