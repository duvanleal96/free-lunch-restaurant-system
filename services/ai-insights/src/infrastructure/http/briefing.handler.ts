import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { getContainer, type Container } from './composition-root.js';
import { toHttpError } from './error-mapper.js';
import { json, traceIdOf } from './responses.js';

/** POST /api/v1/ai/briefing — resumen ejecutivo en español, cacheado 60 s (CRITERIO-4.1). */
export async function handleBriefing(
  event: APIGatewayProxyEventV2,
  deps: Container = getContainer(),
): Promise<APIGatewayProxyStructuredResultV2> {
  const traceId = traceIdOf(event);
  const logger = deps.logger.child({ route: 'POST /ai/briefing' });

  try {
    if (deps.configError !== null) throw deps.configError;

    const briefing = await deps.briefing.execute();
    logger.info('Briefing generado', { traceId, cached: briefing.cached });
    return json(200, briefing);
  } catch (error) {
    return toHttpError(error, traceId, logger);
  }
}

export const handler = (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyStructuredResultV2> => handleBriefing(event);
