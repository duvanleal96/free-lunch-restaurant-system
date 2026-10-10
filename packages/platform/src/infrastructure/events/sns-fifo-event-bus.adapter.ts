import { PublishBatchCommand, type SNSClient } from '@aws-sdk/client-sns';
import type { EventBus, OutboundEvent } from '../../domain/event-bus.port.js';
import type { Logger } from '../../domain/logger.port.js';

const MAX_BATCH = 10;

/**
 * Adaptador de producción del puerto `EventBus` sobre **SNS FIFO** (ADR-0002).
 *
 * El topic hace fan-out a las 4 colas SQS FIFO; cada suscripción filtra por el atributo
 * `eventType`, así que la cola de `market` jamás ve un `DishDelivered`. El productor no
 * conoce a sus consumidores: publica un tipo de evento y se acabó.
 *
 * `MessageGroupId` y `MessageDeduplicationId` se propagan del topic a las colas, de modo
 * que el single-flight por ingrediente (CRITERIO-2.7) sigue valiendo extremo a extremo.
 */
export class SnsFifoEventBus implements EventBus {
  public constructor(
    private readonly sns: SNSClient,
    private readonly topicArn: string,
    private readonly logger: Logger,
  ) {}

  public async publish<T>(message: OutboundEvent<T>): Promise<void> {
    await this.publishAll([message as OutboundEvent]);
  }

  public async publishAll(messages: readonly OutboundEvent[]): Promise<void> {
    for (let i = 0; i < messages.length; i += MAX_BATCH) {
      const chunk = messages.slice(i, i + MAX_BATCH);
      const result = await this.sns.send(
        new PublishBatchCommand({
          TopicArn: this.topicArn,
          PublishBatchRequestEntries: chunk.map((message, index) => ({
            Id: `${index}-${message.envelope.eventId.replace(/-/g, '')}`.slice(0, 80),
            Message: JSON.stringify(message.envelope),
            MessageGroupId: message.groupId,
            MessageDeduplicationId: message.dedupeId ?? message.envelope.eventId,
            MessageAttributes: {
              // Clave del enrutamiento: las suscripciones filtran por este atributo.
              eventType: { DataType: 'String', StringValue: message.envelope.eventType },
              ...Object.fromEntries(
                Object.entries(message.attributes ?? {}).map(([name, value]) => [
                  name,
                  { DataType: 'String', StringValue: value },
                ]),
              ),
            },
          })),
        }),
      );

      if (result.Failed && result.Failed.length > 0) {
        this.logger.error('event_publish_failed', {
          topicArn: this.topicArn,
          failed: result.Failed.map((f) => ({ id: f.Id, code: f.Code, message: f.Message })),
        });
        throw new Error(`No se pudieron publicar ${result.Failed.length} eventos en el topic`);
      }
    }
  }
}
