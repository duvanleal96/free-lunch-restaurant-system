import type { Clock } from '../../domain/clock.port.js';
import type { IdGenerator } from '../../domain/id-generator.port.js';
import type { RandomSource } from '../../domain/random.port.js';

/** Reloj fijo y avanzable: los tests no dependen del reloj real (ADR-0003). */
export class FixedClock implements Clock {
  private current: Date;

  public constructor(start: Date | string = '2026-01-01T00:00:00.000Z') {
    this.current = typeof start === 'string' ? new Date(start) : new Date(start);
  }

  public now(): Date {
    return new Date(this.current);
  }

  public nowIso(): string {
    return this.current.toISOString();
  }

  public epochSeconds(): number {
    return Math.floor(this.current.getTime() / 1000);
  }

  public advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

/** IDs secuenciales con forma de UUID: `EventEnvelopeSchema` exige `z.string().uuid()`. */
export class SequentialIdGenerator implements IdGenerator {
  private counter = 0;

  public constructor(private readonly prefix: string = '00000000') {}

  public next(): string {
    this.counter += 1;
    const tail = this.counter.toString(16).padStart(12, '0');
    return `${this.prefix}-0000-7000-8000-${tail}`;
  }
}

/** Secuencia determinista de "aleatorios": el jitter y la receta dejan de ser azar. */
export class ScriptedRandomSource implements RandomSource {
  private index = 0;

  public constructor(private readonly values: readonly number[] = [0.5]) {}

  public next(): number {
    const value = this.values[this.index % this.values.length] ?? 0;
    this.index += 1;
    return value;
  }
}
