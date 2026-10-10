import { CircuitBreaker } from '@restaurant/platform';
import { FixedClock, ScriptedRandomSource } from '@restaurant/platform/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketCircuitOpenError, MarketUnavailableError } from '../src/domain/errors.js';
import { AlegraMarketGateway } from '../src/infrastructure/market/alegra-market.gateway.js';
import { silentLogger } from './support.js';

const sold = (quantitySold: number): Response =>
  new Response(JSON.stringify({ quantitySold }), { status: 200 });

const status = (code: number): Response => new Response('error', { status: code });

describe('AlegraMarketGateway', () => {
  let clock: FixedClock;
  let breaker: CircuitBreaker;
  let fetchImpl: ReturnType<typeof vi.fn>;
  let gateway: AlegraMarketGateway;

  /** Lanza `buy` y deja correr el backoff simulado; nunca espera de verdad. */
  const settle = async <T>(pending: Promise<T>): Promise<T | unknown> => {
    const outcome = pending.then(
      (value) => value,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    return outcome;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    clock = new FixedClock('2026-01-01T00:00:00.000Z');
    breaker = new CircuitBreaker({ failureThreshold: 3, openMs: 30_000, clock });
    fetchImpl = vi.fn();
    gateway = new AlegraMarketGateway(
      { baseUrl: 'https://market.test/', timeoutMs: 5_000, maxAttempts: 3 },
      breaker,
      new ScriptedRandomSource([0.5]),
      clock,
      silentLogger,
      fetchImpl as unknown as typeof fetch,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('successful responses', () => {
    it('returns the quantity the market sold', async () => {
      // GIVEN una plaza que vende 4 unidades
      fetchImpl.mockImplementation(async () => sold(4));

      // WHEN se compra tomato
      const quote = await settle(gateway.buy('tomato'));

      // THEN la cotización lleva quantitySold = 4
      expect(quote).toMatchObject({ quantitySold: 4, attempts: 1 });
    });

    it('calls the buy endpoint with the encoded ingredient and no double slash', async () => {
      // GIVEN una plaza operativa
      fetchImpl.mockImplementation(async () => sold(4));

      // WHEN se compra tomato con una baseUrl que termina en /
      await settle(gateway.buy('tomato'));

      // THEN la URL es https://market.test/buy?ingredient=tomato
      expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://market.test/buy?ingredient=tomato');
    });

    it('sends an explicit timeout signal on every call', async () => {
      // GIVEN una plaza operativa
      fetchImpl.mockImplementation(async () => sold(4));

      // WHEN se compra
      await settle(gateway.buy('tomato'));

      // THEN la petición lleva un AbortSignal (timeout obligatorio)
      expect(fetchImpl.mock.calls[0]?.[1]).toMatchObject({ signal: expect.any(AbortSignal) });
    });

    it('treats quantitySold zero as a valid answer, not as a failure', async () => {
      // GIVEN una plaza sin existencias
      fetchImpl.mockImplementation(async () => sold(0));

      // WHEN se compra
      const quote = await settle(gateway.buy('tomato'));

      // THEN devuelve la cotización con 0 (negocio), sin lanzar
      expect(quote).toMatchObject({ quantitySold: 0 });
    });

    it('quantitySold zero never opens the circuit breaker', async () => {
      // GIVEN una plaza que responde 0 diez veces seguidas
      fetchImpl.mockImplementation(async () => sold(0));
      for (let call = 0; call < 10; call += 1) {
        await settle(gateway.buy('tomato'));
      }

      // WHEN se consulta el breaker
      const state = breaker.state;

      // THEN sigue cerrado (RN-08)
      expect(state).toBe('CLOSED');
    });

    it('measures the latency with the injected clock', async () => {
      // GIVEN una plaza que tarda 420 ms según el reloj inyectado
      fetchImpl.mockImplementation(async () => {
        clock.advance(420);
        return sold(4);
      });

      // WHEN se compra
      const quote = await settle(gateway.buy('tomato'));

      // THEN latencyMs = 420
      expect(quote).toMatchObject({ latencyMs: 420 });
    });
  });

  describe('transient 5xx responses (CRITERIO-2.4)', () => {
    it('retries a 5xx with backoff and succeeds on the second attempt', async () => {
      // GIVEN una plaza que falla una vez y luego responde
      fetchImpl.mockImplementationOnce(async () => status(503)).mockImplementation(async () => sold(4));

      // WHEN se compra
      const quote = await settle(gateway.buy('tomato'));

      // THEN la cotización indica que hizo falta un 2.º intento
      expect(quote).toMatchObject({ quantitySold: 4, attempts: 2 });
    });

    it('retries up to 3 times before giving up', async () => {
      // GIVEN una plaza que siempre responde 500
      fetchImpl.mockImplementation(async () => status(500));

      // WHEN se compra
      await settle(gateway.buy('tomato'));

      // THEN se hicieron exactamente 3 intentos
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it('surfaces MarketUnavailableError after the retries are exhausted', async () => {
      // GIVEN una plaza que siempre responde 500
      fetchImpl.mockImplementation(async () => status(500));

      // WHEN se compra
      const error = await settle(gateway.buy('tomato'));

      // THEN el fallo es de transporte, con los 3 intentos registrados
      expect(error).toMatchObject({ code: 'MARKET_UNAVAILABLE', attempts: 3 });
    });

    it('retries a 429 rate limit like a transient failure', async () => {
      // GIVEN una plaza que limita la tasa una vez
      fetchImpl.mockImplementationOnce(async () => status(429)).mockImplementation(async () => sold(2));

      // WHEN se compra
      const quote = await settle(gateway.buy('tomato'));

      // THEN se recupera en el 2.º intento
      expect(quote).toMatchObject({ quantitySold: 2, attempts: 2 });
    });

    it('does not retry a 4xx client error', async () => {
      // GIVEN una plaza que responde 404
      fetchImpl.mockImplementation(async () => status(404));

      // WHEN se compra
      await settle(gateway.buy('tomato'));

      // THEN un solo intento
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });

    it('retries a 200 whose body does not match the contract', async () => {
      // GIVEN una plaza que responde 200 con un cuerpo inesperado
      fetchImpl.mockImplementation(async () => new Response(JSON.stringify({ foo: 1 }), { status: 200 }));

      // WHEN se compra
      const error = await settle(gateway.buy('tomato'));

      // THEN se trata como fallo de transporte tras 3 intentos
      expect(error).toBeInstanceOf(MarketUnavailableError);
    });
  });

  describe('circuit breaker (CRITERIO-2.4)', () => {
    const failThreeCalls = async (): Promise<void> => {
      fetchImpl.mockImplementation(async () => status(500));
      for (let call = 0; call < 3; call += 1) {
        await settle(gateway.buy('tomato'));
      }
    };

    it('market upstream error opens the circuit breaker after 3 failures', async () => {
      // GIVEN una plaza que responde 5xx de forma sostenida
      // WHEN fallan 3 compras consecutivas
      await failThreeCalls();

      // THEN el circuit breaker queda abierto
      expect(breaker.state).toBe('OPEN');
    });

    it('stays closed after only two consecutive failures', async () => {
      // GIVEN una plaza caída
      fetchImpl.mockImplementation(async () => status(500));

      // WHEN fallan solo 2 compras
      await settle(gateway.buy('tomato'));
      await settle(gateway.buy('tomato'));

      // THEN el circuito sigue cerrado
      expect(breaker.state).toBe('CLOSED');
    });

    it('rejects with MarketCircuitOpenError while the circuit is open', async () => {
      // GIVEN un circuito abierto
      await failThreeCalls();

      // WHEN se intenta comprar otra vez
      const error = await settle(gateway.buy('tomato'));

      // THEN se rechaza sin tocar la red
      expect(error).toBeInstanceOf(MarketCircuitOpenError);
    });

    it('does not call the market at all while the circuit is open', async () => {
      // GIVEN un circuito abierto tras 9 intentos HTTP (3 compras × 3 intentos)
      await failThreeCalls();
      const callsBefore = fetchImpl.mock.calls.length;

      // WHEN se intenta comprar otra vez
      await settle(gateway.buy('tomato'));

      // THEN no hubo ni una llamada HTTP más
      expect(fetchImpl.mock.calls.length).toBe(callsBefore);
    });

    it('admits a probe after the 30 second window and closes on success', async () => {
      // GIVEN un circuito abierto que pasados 30 s encuentra a la plaza recuperada
      await failThreeCalls();
      clock.advance(30_000);
      fetchImpl.mockImplementation(async () => sold(4));

      // WHEN se intenta comprar
      await settle(gateway.buy('tomato'));

      // THEN la sonda funcionó y el circuito se cerró
      expect(breaker.state).toBe('CLOSED');
    });

    it('a success in between resets the consecutive failure count', async () => {
      // GIVEN dos fallos, un éxito y otro fallo
      fetchImpl.mockImplementation(async () => status(500));
      await settle(gateway.buy('tomato'));
      await settle(gateway.buy('tomato'));
      fetchImpl.mockImplementation(async () => sold(4));
      await settle(gateway.buy('tomato'));
      fetchImpl.mockImplementation(async () => status(500));

      // WHEN falla una compra más
      await settle(gateway.buy('tomato'));

      // THEN no se acumulan 3 fallos consecutivos: sigue cerrado
      expect(breaker.state).toBe('CLOSED');
    });
  });

  describe('network failures and timeouts (CRITERIO-2.4)', () => {
    it('reports a timeout as MarketUnavailableError', async () => {
      // GIVEN una plaza que no responde antes del timeout de 5 s
      fetchImpl.mockImplementation(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      });

      // WHEN se compra
      const error = await settle(gateway.buy('tomato'));

      // THEN el fallo es de transporte (nunca un quantitySold falso)
      expect(error).toBeInstanceOf(MarketUnavailableError);
    });

    // BUG REPORTADO (ver informe): `isRetryable` solo acepta `TransportError`, la clase
    // privada que se lanza para 5xx/429/cuerpo inválido. Un timeout o un error de red
    // (`fetch` rechaza con `TimeoutError` / `TypeError`) NO es `TransportError`, así que se
    // intenta una sola vez, contra los 3 intentos que exige CRITERIO-2.4.
    it.fails('retries a request that exceeds the 5 second timeout up to 3 times', async () => {
      // GIVEN una plaza que no responde antes del timeout de 5 s
      fetchImpl.mockImplementation(async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      });

      // WHEN se compra
      await settle(gateway.buy('tomato'));

      // THEN CRITERIO-2.4: se reintenta con backoff hasta 3 veces
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });

    it.fails('retries a connection reset up to 3 times', async () => {
      // GIVEN una caída de red (fetch rechaza con TypeError, como hace undici)
      fetchImpl.mockImplementation(async () => {
        throw new TypeError('fetch failed');
      });

      // WHEN se compra
      await settle(gateway.buy('tomato'));

      // THEN CRITERIO-2.4: se reintenta hasta 3 veces
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    });
  });
});
