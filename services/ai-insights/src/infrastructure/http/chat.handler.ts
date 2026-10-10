import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { ChatRequestSchema } from '@restaurant/contracts';
import { InvalidRequestError } from '../../domain/errors.js';
import { getContainer, type Container } from './composition-root.js';
import { toHttpError } from './error-mapper.js';
import { json, parseJsonBody, traceIdOf } from './responses.js';

/** POST /api/v1/ai/chat — copiloto con function calling de solo lectura (CRITERIO-4.3). */
export async function handleChat(
  event: APIGatewayProxyEventV2,
  deps: Container = getContainer(),
): Promise<APIGatewayProxyStructuredResultV2> {
  const traceId = traceIdOf(event);
  const logger = deps.logger.child({ route: 'POST /ai/chat' });

  try {
    if (deps.configError !== null) throw deps.configError;

    const parsed = ChatRequestSchema.safeParse(readBody(event));
    if (!parsed.success) {
      throw new InvalidRequestError(
        'El mensaje debe tener entre 1 y 1000 caracteres.',
        parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
      );
    }

    const reply = await deps.chat.execute(parsed.data);
    logger.info('Respuesta del copiloto generada', { traceId, toolsUsed: reply.toolsUsed });
    return json(200, reply);
  } catch (error) {
    return toHttpError(error, traceId, logger);
  }
}

function readBody(event: APIGatewayProxyEventV2): unknown {
  const body = parseJsonBody(event);
  if (body === null) throw new InvalidRequestError('El cuerpo de la petición no es JSON válido.');
  return body;
}

export const handler = (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> => handleChat(event);
