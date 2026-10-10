import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import type { HttpResponse } from './responses.js';
import { method, path } from './request.js';

export interface RouteMatch {
  readonly params: Readonly<Record<string, string>>;
}

export type RouteHandler = (
  event: APIGatewayProxyEventV2,
  match: RouteMatch,
) => Promise<HttpResponse>;

export interface Route {
  readonly method: string;
  /** Patrón con segmentos dinámicos: `/api/v1/orders/{orderId}`. */
  readonly pattern: string;
  readonly handler: RouteHandler;
}

const matchPattern = (
  pattern: string,
  actual: string,
): Readonly<Record<string, string>> | null => {
  const expected = pattern.split('/');
  const given = actual.split('/');
  if (expected.length !== given.length) return null;

  const params: Record<string, string> = {};
  for (let i = 0; i < expected.length; i += 1) {
    const segment = expected[i] ?? '';
    const value = given[i] ?? '';
    if (segment.startsWith('{') && segment.endsWith('}')) {
      const name = segment.slice(1, -1);
      if (value === '') return null;
      params[name] = decodeURIComponent(value);
      continue;
    }
    if (segment !== value) return null;
  }
  return params;
};

/**
 * Enrutador mínimo sobre el evento nativo de Lambda. No es un framework HTTP:
 * no abre sockets, no tiene middleware ni ciclo de vida — es `find` sobre un array.
 */
export const createRouter =
  (
    routes: readonly Route[],
    notFound: (event: APIGatewayProxyEventV2) => HttpResponse,
  ) =>
  async (event: APIGatewayProxyEventV2): Promise<HttpResponse> => {
    const verb = method(event);
    const target = path(event);
    for (const route of routes) {
      if (route.method !== verb) continue;
      const params = matchPattern(route.pattern, target);
      if (params) return route.handler(event, { params });
    }
    return notFound(event);
  };
