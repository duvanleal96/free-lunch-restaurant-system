import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  SQSBatchResponse,
  SQSEvent,
} from 'aws-lambda';
import { handler as dishOutcomeConsumer } from './infrastructure/events/dish-outcome.consumer.js';
import { handler as httpHandler } from './infrastructure/http/api.handler.js';
import { isSqsEvent } from './infrastructure/events/is-sqs-event.js';

/**
 * Entrypoint único del servicio (`index.handler`).
 *
 * La misma función atiende la Function URL y la cola `order-progress`: una Lambda menos
 * que desplegar, un contenedor caliente compartido y un composition root reutilizado.
 * El despacho mira la forma del evento nativo — no hay framework ni enrutador de servidor.
 */
export const handler = async (
  event: APIGatewayProxyEventV2 | SQSEvent,
): Promise<APIGatewayProxyStructuredResultV2 | SQSBatchResponse> =>
  isSqsEvent(event) ? dishOutcomeConsumer(event) : httpHandler(event);
