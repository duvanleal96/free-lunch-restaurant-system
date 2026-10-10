import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { API_PREFIX } from '@restaurant/contracts';
import { getContainer } from './composition-root.js';
import { handleBriefing } from './briefing.handler.js';
import { handleChat } from './chat.handler.js';
import { errorResponse, json, methodOf, noContent, pathOf, traceIdOf } from './responses.js';

const ROUTES = {
  briefing: `${API_PREFIX}/ai/briefing`,
  chat: `${API_PREFIX}/ai/chat`,
  health: `${API_PREFIX}/ai/health`,
} as const;

/**
 * Router sobre el evento nativo de Lambda Function URL. Cero frameworks HTTP:
 * ni Express, ni Fastify, ni NestJS, ni Hono (requisito del reto).
 */
export async function handler(
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> {
  const method = methodOf(event);
  const path = pathOf(event);

  if (method === 'OPTIONS') return noContent();

  if (method === 'GET' && (path === ROUTES.health || path === '/health')) {
    return json(200, {
      status: 'ok',
      model: getContainer().env.GEMINI_MODEL,
      aiConfigured: getContainer().configError === null,
    });
  }

  if (method === 'POST' && path === ROUTES.briefing) return handleBriefing(event);
  if (method === 'POST' && path === ROUTES.chat) return handleChat(event);

  return errorResponse(
    404,
    'INTERNAL_ERROR',
    `No existe la ruta ${method} ${path}.`,
    traceIdOf(event),
  );
}
