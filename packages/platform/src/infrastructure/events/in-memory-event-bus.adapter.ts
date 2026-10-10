import type { EventBus, OutboundEvent } from '../../domain/event-bus.port.js';

/** Adaptador de test del puerto `EventBus`: guarda lo publicado para poder afirmarlo. */
export class InMemoryEventBus implements EventBus {
  public readonly published: OutboundEvent[] = [];

  public async publish<T>(message: OutboundEvent<T>): Promise<void> {
    this.published.push(message as OutboundEvent);
  }

  public async publishAll(messages: readonly OutboundEvent[]): Promise<void> {
    this.published.push(...messages);
  }

  public ofType(eventType: string): OutboundEvent[] {
    return this.published.filter((m) => m.envelope.eventType === eventType);
  }

  public clear(): void {
    this.published.length = 0;
  }
}
