import {
  EVENT_PAYLOAD_SCHEMAS,
  EventEnvelopeSchema,
  type EventEnvelope,
  type EventType,
} from '@restaurant/contracts';
import type { Clock } from './clock.port.js';
import type { IdGenerator } from './id-generator.port.js';
import { InvalidEventError } from './errors.js';

export interface EventFactoryDeps {
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

export interface CausationContext {
  /** `orderId`: atraviesa toda la saga de punta a punta. */
  readonly correlationId: string;
  /** `eventId` del evento que provocó este. Si no hay padre, se usa el propio. */
  readonly causationId?: string;
}

/**
 * Construye un `EventEnvelope` validando el payload contra su esquema Zod
 * (regla de backend.md: se valida al publicar Y al consumir).
 */
export const createEvent = <K extends EventType>(
  eventType: K,
  payload: unknown,
  context: CausationContext,
  deps: EventFactoryDeps,
): EventEnvelope<unknown> => {
  const parsed = EVENT_PAYLOAD_SCHEMAS[eventType].safeParse(payload);
  if (!parsed.success) {
    throw new InvalidEventError(eventType, parsed.error.message);
  }
  const eventId = deps.ids.next();
  return {
    eventId,
    eventType,
    version: 1,
    occurredAt: deps.clock.nowIso(),
    correlationId: context.correlationId,
    causationId: context.causationId ?? eventId,
    payload: parsed.data,
  };
};

/**
 * Decodifica y valida un sobre recibido. Devuelve el payload ya tipado por su esquema.
 * Un sobre que no cumple el contrato es un mensaje envenenado: `InvalidEventError`.
 */
export const parseEnvelope = (raw: unknown): EventEnvelope<unknown> => {
  const envelope = EventEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    throw new InvalidEventError('unknown', envelope.error.message);
  }
  return envelope.data as EventEnvelope<unknown>;
};

export const parsePayload = <K extends EventType>(
  eventType: K,
  envelope: EventEnvelope<unknown>,
): ReturnType<(typeof EVENT_PAYLOAD_SCHEMAS)[K]['parse']> => {
  const parsed = EVENT_PAYLOAD_SCHEMAS[eventType].safeParse(envelope.payload);
  if (!parsed.success) {
    throw new InvalidEventError(eventType, parsed.error.message);
  }
  return parsed.data as ReturnType<(typeof EVENT_PAYLOAD_SCHEMAS)[K]['parse']>;
};
