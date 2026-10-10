import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { retry } from '../src/infrastructure/resilience/retry.js';
import { ScriptedRandomSource } from '../src/testing.js';

describe('retry', () => {
  beforeEach(() => {
    // Los reintentos duermen con `setTimeout`: el reloj simulado evita esperas reales.
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the first result without waiting when the operation succeeds', async () => {
    // GIVEN una operación que funciona a la primera
    const operation = vi.fn().mockResolvedValue('ok');

    // WHEN se ejecuta con reintentos
    const result = await retry(operation, {
      attempts: 3,
      random: new ScriptedRandomSource([0.5]),
    });

    // THEN devuelve el resultado
    expect(result).toBe('ok');
  });

  it('retries a transient failure and returns the eventual success', async () => {
    // GIVEN una operación que falla una vez y luego funciona
    const operation = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValue('ok');

    // WHEN se ejecuta y se avanza el tiempo del backoff (500 ms)
    const pending = retry(operation, { attempts: 3, random: new ScriptedRandomSource([0.5]) });
    await vi.advanceTimersByTimeAsync(500);

    // THEN el segundo intento devuelve el resultado
    await expect(pending).resolves.toBe('ok');
  });

  it('gives up after the configured number of attempts', async () => {
    // GIVEN una operación que siempre falla
    const operation = vi.fn().mockRejectedValue(new Error('boom'));

    // WHEN se agotan los 3 intentos
    const pending = retry(operation, { attempts: 3, random: new ScriptedRandomSource([0.5]) });
    const assertion = expect(pending).rejects.toThrow('boom');
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    // THEN la operación se invocó exactamente 3 veces
    expect(operation).toHaveBeenCalledTimes(3);
  });

  it('does not retry errors the caller marks as non retryable', async () => {
    // GIVEN un error que isRetryable rechaza (p. ej. un 4xx)
    const operation = vi.fn().mockRejectedValue(new Error('400'));

    // WHEN se ejecuta
    const pending = retry(operation, {
      attempts: 3,
      random: new ScriptedRandomSource([0.5]),
      isRetryable: () => false,
    });
    await expect(pending).rejects.toThrow('400');

    // THEN se intentó una sola vez
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('reports each retry with its attempt number and backoff delay', async () => {
    // GIVEN un observador de reintentos
    const onRetry = vi.fn();
    const operation = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValue('ok');

    // WHEN el primer intento falla
    const pending = retry(operation, {
      attempts: 3,
      random: new ScriptedRandomSource([0.5]),
      onRetry,
    });
    await vi.advanceTimersByTimeAsync(500);
    await pending;

    // THEN se notifica el intento 1 con el retardo de 500 ms
    expect(onRetry).toHaveBeenCalledWith(1, 500, expect.any(Error));
  });

  it('always runs at least one attempt even when configured with zero', async () => {
    // GIVEN attempts = 0 (configuración degenerada)
    const operation = vi.fn().mockResolvedValue('ok');

    // WHEN se ejecuta
    await retry(operation, { attempts: 0, random: new ScriptedRandomSource([0.5]) });

    // THEN la operación se ejecuta una vez
    expect(operation).toHaveBeenCalledTimes(1);
  });
});
