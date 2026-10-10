import type { TtlCache } from '../../domain/ports/cache.port.js';
import type { Clock } from '../../domain/ports/clock.port.js';

interface Entry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}

/**
 * Caché en memoria del contenedor Lambda. Suficiente para el briefing (60 s):
 * sin dependencias, sin costo y se pierde sin consecuencias en un arranque en frío.
 */
export class InMemoryTtlCache<T> implements TtlCache<T> {
  private readonly entries = new Map<string, Entry<T>>();

  constructor(private readonly clock: Clock) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAtMs <= this.clock.epochMs()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (ttlMs <= 0) return;
    this.entries.set(key, { value, expiresAtMs: this.clock.epochMs() + ttlMs });
  }

  clear(): void {
    this.entries.clear();
  }
}
