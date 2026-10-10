import { beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../src/infrastructure/resilience/circuit-breaker.js';
import { FixedClock } from '../src/testing.js';

describe('CircuitBreaker', () => {
  let clock: FixedClock;
  let breaker: CircuitBreaker;

  beforeEach(() => {
    clock = new FixedClock('2026-01-01T00:00:00.000Z');
    breaker = new CircuitBreaker({ failureThreshold: 3, openMs: 30_000, clock });
  });

  it('starts closed and lets calls through', () => {
    // GIVEN un breaker recién creado
    // WHEN se consulta
    const allowed = breaker.canAttempt();

    // THEN permite la llamada
    expect(allowed).toBe(true);
  });

  it('stays closed below the failure threshold', () => {
    // GIVEN dos fallos consecutivos (umbral 3)
    breaker.recordFailure();
    breaker.recordFailure();

    // WHEN se consulta el estado
    const state = breaker.state;

    // THEN sigue cerrado
    expect(state).toBe('CLOSED');
  });

  it('opens after three consecutive failures', () => {
    // GIVEN tres fallos consecutivos
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    // WHEN se consulta el estado
    const state = breaker.state;

    // THEN el circuito está abierto
    expect(state).toBe('OPEN');
  });

  it('rejects calls while open', () => {
    // GIVEN un circuito abierto
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    // WHEN se pregunta si se puede intentar
    const allowed = breaker.canAttempt();

    // THEN no se intenta la llamada
    expect(allowed).toBe(false);
  });

  it('stays open until the 30 second window elapses', () => {
    // GIVEN un circuito abierto y 29,9 s después
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    clock.advance(29_999);

    // WHEN se consulta el estado
    const state = breaker.state;

    // THEN todavía está abierto
    expect(state).toBe('OPEN');
  });

  it('goes half-open after 30 seconds and admits a probe', () => {
    // GIVEN un circuito abierto y 30 s después
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    clock.advance(30_000);

    // WHEN se consulta si se puede sondear
    const allowed = breaker.canAttempt();

    // THEN deja pasar una sonda
    expect(allowed).toBe(true);
  });

  it('closes again when the probe succeeds', () => {
    // GIVEN un circuito semiabierto
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();
    clock.advance(30_000);

    // WHEN la sonda tiene éxito
    breaker.recordSuccess();

    // THEN vuelve a cerrarse
    expect(breaker.state).toBe('CLOSED');
  });

  it('a success resets the consecutive failure counter', () => {
    // GIVEN dos fallos y un éxito
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();

    // WHEN se registra un fallo más
    breaker.recordFailure();

    // THEN el contador parte de cero: un solo fallo consecutivo
    expect(breaker.consecutiveFailures).toBe(1);
  });

  it('reset returns the breaker to its initial state', () => {
    // GIVEN un circuito abierto
    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordFailure();

    // WHEN se reinicia
    breaker.reset();

    // THEN queda cerrado
    expect(breaker.state).toBe('CLOSED');
  });
});
