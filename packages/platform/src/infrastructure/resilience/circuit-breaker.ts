import type { Clock } from '../../domain/clock.port.js';

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface CircuitBreakerOptions {
  /** Fallos consecutivos que abren el circuito. CRITERIO-2.4 pide 3. */
  readonly failureThreshold: number;
  /** Tiempo que permanece abierto antes de dejar pasar una sonda. CRITERIO-2.4 pide 30 s. */
  readonly openMs: number;
  readonly clock: Clock;
}

/**
 * Circuit breaker para la plaza de mercado (CRITERIO-2.4).
 *
 * Se instancia a nivel de módulo en el composition root para que su estado sobreviva
 * entre invocaciones calientes del mismo contenedor Lambda.
 */
export class CircuitBreaker {
  private failures = 0;

  private openedAtMs: number | null = null;

  public constructor(private readonly options: CircuitBreakerOptions) {}

  public get state(): CircuitState {
    if (this.openedAtMs === null) return 'CLOSED';
    const elapsed = this.options.clock.now().getTime() - this.openedAtMs;
    return elapsed >= this.options.openMs ? 'HALF_OPEN' : 'OPEN';
  }

  /** `false` ⇒ ni siquiera se intenta la llamada; el mensaje se reencola. */
  public canAttempt(): boolean {
    return this.state !== 'OPEN';
  }

  public recordSuccess(): void {
    this.failures = 0;
    this.openedAtMs = null;
  }

  public recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.options.failureThreshold) {
      this.openedAtMs = this.options.clock.now().getTime();
    }
  }

  public get consecutiveFailures(): number {
    return this.failures;
  }

  /** Solo para tests: devuelve el breaker a su estado inicial. */
  public reset(): void {
    this.failures = 0;
    this.openedAtMs = null;
  }
}
