import { describe, expect, it } from 'vitest';
import {
  computeBackoffDelayMs,
  DEFAULT_BACKOFF,
  toVisibilitySeconds,
} from '../src/domain/retry-policy.js';
import { ScriptedRandomSource } from '../src/testing.js';

describe('computeBackoffDelayMs', () => {
  it('first retry with neutral jitter waits the base delay', () => {
    // GIVEN una fuente de azar neutra (0.5 = sin desviación)
    const random = new ScriptedRandomSource([0.5]);

    // WHEN se calcula el retardo del primer reintento
    const delay = computeBackoffDelayMs(1, random);

    // THEN es exactamente el retardo base
    expect(delay).toBe(500);
  });

  it('delay doubles on every attempt', () => {
    // GIVEN azar neutro
    const random = new ScriptedRandomSource([0.5]);

    // WHEN se calcula el tercer reintento (500 · 2²)
    const delay = computeBackoffDelayMs(3, random);

    // THEN el crecimiento es exponencial
    expect(delay).toBe(2000);
  });

  it('delay never exceeds the configured maximum', () => {
    // GIVEN el peor jitter posible y un intento muy alto
    const random = new ScriptedRandomSource([1]);

    // WHEN se calcula el retardo
    const delay = computeBackoffDelayMs(50, random);

    // THEN queda acotado por maxDelayMs
    expect(delay).toBe(DEFAULT_BACKOFF.maxDelayMs);
  });

  it('lowest jitter shortens the delay by the jitter ratio', () => {
    // GIVEN el azar en su mínimo
    const random = new ScriptedRandomSource([0]);

    // WHEN se calcula el primer reintento
    const delay = computeBackoffDelayMs(1, random);

    // THEN el retardo baja a base · (1 - jitterRatio)
    expect(delay).toBe(250);
  });

  it('highest jitter lengthens the delay by the jitter ratio', () => {
    // GIVEN el azar en su máximo
    const random = new ScriptedRandomSource([1]);

    // WHEN se calcula el primer reintento
    const delay = computeBackoffDelayMs(1, random);

    // THEN el retardo sube a base · (1 + jitterRatio)
    expect(delay).toBe(750);
  });

  it('two different random draws produce different delays so consumers do not retry in lockstep', () => {
    // GIVEN dos consumidores que fallaron a la vez, con azar distinto
    const first = computeBackoffDelayMs(2, new ScriptedRandomSource([0.1]));
    const second = computeBackoffDelayMs(2, new ScriptedRandomSource([0.9]));

    // WHEN se comparan sus retardos
    const differ = first !== second;

    // THEN el jitter los desincroniza
    expect(differ).toBe(true);
  });

  it('attempt zero is treated as the first attempt', () => {
    // GIVEN un intento inválido (0)
    const random = new ScriptedRandomSource([0.5]);

    // WHEN se calcula el retardo
    const delay = computeBackoffDelayMs(0, random);

    // THEN se comporta como el primer intento
    expect(delay).toBe(500);
  });
});

describe('toVisibilitySeconds', () => {
  it('rounds sub-second delays up to one second', () => {
    // GIVEN un retardo de 500 ms
    // WHEN se convierte a segundos de visibility timeout
    const seconds = toVisibilitySeconds(500);

    // THEN SQS recibe al menos 1 s
    expect(seconds).toBe(1);
  });

  it('rounds fractional seconds up', () => {
    // GIVEN 1500 ms
    // WHEN se convierte
    const seconds = toVisibilitySeconds(1500);

    // THEN se redondea hacia arriba
    expect(seconds).toBe(2);
  });

  it('caps at the SQS maximum of 12 hours', () => {
    // GIVEN un retardo absurdamente largo
    // WHEN se convierte
    const seconds = toVisibilitySeconds(10 ** 12);

    // THEN no supera el máximo de SQS
    expect(seconds).toBe(43_200);
  });
});
