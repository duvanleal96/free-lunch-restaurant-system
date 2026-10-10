/**
 * Adaptadores en memoria de los puertos de plataforma (ADR-0003).
 * Punto de entrada separado: el bundle de producción nunca los incluye.
 */
export { InMemoryEventBus } from './infrastructure/events/in-memory-event-bus.adapter.js';
export { InMemoryRetryScheduler } from './infrastructure/events/sqs-retry-scheduler.adapter.js';
export { InMemoryIdempotencyStore } from './infrastructure/persistence/in-memory-idempotency-store.adapter.js';
export {
  FixedClock,
  ScriptedRandomSource,
  SequentialIdGenerator,
} from './infrastructure/testing/deterministic.js';
