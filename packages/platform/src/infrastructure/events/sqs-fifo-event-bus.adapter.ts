import {
  SendMessageBatchCommand,
  type SendMessageBatchRequestEntry,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import type { EventType } from '@restaurant/contracts';
import type {
  EventBus,
  EventRoutes,
  OutboundEvent,
} from '../../domain/event-bus.port.js';
import type { Logger } from '../../domain/logger.port.js';

const MAX_BATCH = 10;

interface Destined {
  readonly queueUrl: string;
  readonly entry: SendMessageBatchRequestEntry;
}

/**
 * Adaptador de producción del puerto `EventBus` (ADR-0002).
 *
 * El enrutamiento `eventType → cola(s)` llega por configuración: el caso de uso solo
 * sabe que publica `DishCreated`, nunca a qué cola va. Cambiar de topología es cambiar
 * una variable de entorno, no código de negocio.
 */
export class SqsFifoEventBus implements EventBus {
  public constructor(
    private readonly sqs: SQSClient,
    private readonly routes: EventRoutes,
    private readonly logger: Logger,
  ) {}

  public async publish<T>(message: OutboundEvent<T>): Promise<void> {
    await this.publishAll([message as OutboundEvent]);
  }

  public async publishAll(messages: readonly OutboundEvent[]): Promise<void> {
    const destined = messages.flatMap((message) => this.resolve(message));
    if (destined.length === 0) return;

    const byQueue = new Map<string, SendMessageBatchRequestEntry[]>();
    for (const item of destined) {
      const bucket = byQueue.get(item.queueUrl);
      if (bucket) bucket.push(item.entry);
      else byQueue.set(item.queueUrl, [item.entry]);
    }

    await Promise.all(
      [...byQueue.entries()].map(([queueUrl, entries]) => this.send(queueUrl, entries)),
    );
  }

  private async send(
    queueUrl: string,
    entries: readonly SendMessageBatchRequestEntry[],
  ): Promise<void> {
    for (let i = 0; i < entries.length; i += MAX_BATCH) {
      const chunk = entries.slice(i, i + MAX_BATCH);
      const result = await this.sqs.send(
        new SendMessageBatchCommand({ QueueUrl: queueUrl, Entries: [...chunk] }),
      );
      if (result.Failed && result.Failed.length > 0) {
        // No se traga el fallo: si un evento no sale, el consumer debe reintentar
        // el lote completo (los consumidores son idempotentes, RN-13).
        this.logger.error('event_publish_failed', {
          queueUrl,
          failed: result.Failed.map((f) => ({ id: f.Id, code: f.Code, message: f.Message })),
        });
        throw new Error(`No se pudieron publicar ${result.Failed.length} eventos en ${queueUrl}`);
      }
    }
  }

  private resolve(message: OutboundEvent): Destined[] {
    const eventType = message.envelope.eventType as EventType;
    const targets = this.routes[eventType] ?? [];
    if (targets.length === 0) {
      this.logger.warn('event_without_route', { eventType });
      return [];
    }
    return targets.map((queueUrl, index) => ({
      queueUrl,
      entry: {
        Id: `${message.envelope.eventId.replace(/-/g, '')}-${index}`.slice(0, 80),
        MessageBody: JSON.stringify(message.envelope),
        MessageGroupId: message.groupId,
        MessageDeduplicationId: message.dedupeId ?? message.envelope.eventId,
        ...(message.attributes && Object.keys(message.attributes).length > 0
          ? {
              MessageAttributes: Object.fromEntries(
                Object.entries(message.attributes).map(([name, value]) => [
                  name,
                  { DataType: 'String', StringValue: value },
                ]),
              ),
            }
          : {}),
      },
    }));
  }
}
