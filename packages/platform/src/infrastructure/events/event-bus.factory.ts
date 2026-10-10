import { SNSClient } from '@aws-sdk/client-sns';
import { SQSClient } from '@aws-sdk/client-sqs';
import type { EventBus, EventRoutes } from '../../domain/event-bus.port.js';
import type { Logger } from '../../domain/logger.port.js';
import { SnsFifoEventBus } from './sns-fifo-event-bus.adapter.js';
import { SqsFifoEventBus } from './sqs-fifo-event-bus.adapter.js';

export interface EventBusConfig {
  /** Topología de producción: topic SNS FIFO con fan-out por `eventType` (ADR-0002). */
  readonly topicArn?: string | undefined;
  /** Topología local (LocalStack / docker-compose): envío directo a colas por tipo. */
  readonly routes?: EventRoutes;
  readonly region: string;
  readonly snsEndpoint?: string | undefined;
  readonly sqsEndpoint?: string | undefined;
}

/**
 * Elige el adaptador del puerto `EventBus` según la configuración del entorno.
 *
 * Que exista esta elección es justamente lo que demuestra que el diseño es agnóstico
 * al broker (ADR-0003): el caso de uso no cambia una línea entre SNS y SQS directo.
 */
export const createEventBus = (config: EventBusConfig, logger: Logger): EventBus => {
  if (config.topicArn) {
    const sns = new SNSClient({
      region: config.region,
      ...(config.snsEndpoint ? { endpoint: config.snsEndpoint } : {}),
    });
    return new SnsFifoEventBus(sns, config.topicArn, logger);
  }
  const sqs = new SQSClient({
    region: config.region,
    ...(config.sqsEndpoint ? { endpoint: config.sqsEndpoint } : {}),
  });
  return new SqsFifoEventBus(sqs, config.routes ?? {}, logger);
};
