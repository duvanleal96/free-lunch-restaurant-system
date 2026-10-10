import type { Clock } from '../../domain/clock.port.js';

export class SystemClock implements Clock {
  public now(): Date {
    return new Date();
  }

  public nowIso(): string {
    return new Date().toISOString();
  }

  public epochSeconds(): number {
    return Math.floor(Date.now() / 1000);
  }
}

export const systemClock: Clock = new SystemClock();
