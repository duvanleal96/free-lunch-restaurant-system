import type { EventEnvelope, EventType } from '@restaurant/contracts';

/**
 * Mensaje saliente: el sobre más los metadatos de transporte.
 *
 * `groupId` NO es un detalle de configuración (ADR-0002): define qué operaciones se
 * serializan entre sí. `ingredient` para compras (single-flight contra la plaza),
 * `dishId` para el ciclo de vida del plato, `orderId` para los contadores del pedido.
 */
export interface OutboundEvent<T = unknown> {
  readonly envelope: EventEnvelope<T>;
  readonly groupId: string;
  /** Deduplicación FIFO. Por defecto, el `eventId`. */
  readonly dedupeId?: string;
  /** Metadatos de transporte que no forman parte del contrato del evento (p. ej. `attempt`). */
  readonly attributes?: Readonly<Record<string, string>>;
}

/**
 * Puerto de publicación de eventos (ADR-0002). El dominio y los casos de uso
 * publican SIEMPRE por aquí; jamás contra el cliente de SQS.
 */
export interface EventBus {
  publish<T>(message: OutboundEvent<T>): Promise<void>;
  publishAll(messages: readonly OutboundEvent[]): Promise<void>;
}

/** Tabla de enrutamiento `eventType → destinos`. La resuelve la infraestructura. */
export type EventRoutes = Partial<Record<EventType, readonly string[]>>;
