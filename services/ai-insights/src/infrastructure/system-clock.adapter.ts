import type { Clock } from '../domain/ports/clock.port.js';

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }

  nowIso(): string {
    return this.now().toISOString();
  }

  epochMs(): number {
    return Date.now();
  }
}
