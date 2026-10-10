import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCreateOrder } from '@/hooks/use-create-order';
import { DASHBOARD_QUERY_KEY } from '@/hooks/use-dashboard';
import { createOrder } from '@/lib/api/orders';
import { newIdempotencyKey } from '@/lib/api/http';
import { createTestQueryClient, createWrapper, deferred, makeOrder } from '../test-utils';

vi.mock('@/lib/api/orders', () => ({ createOrder: vi.fn(), getOrders: vi.fn() }));
vi.mock('@/lib/api/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/http')>()),
  newIdempotencyKey: vi.fn(),
}));

const createOrderMock = vi.mocked(createOrder);
const newKeyMock = vi.mocked(newIdempotencyKey);

/** Claves deterministas y distintas: key-1, key-2, key-3... */
function stubSequentialKeys(): void {
  let counter = 0;
  newKeyMock.mockImplementation(() => `key-${++counter}`);
}

/** Argumento `idempotencyKey` de la n-ésima llamada a `createOrder`. */
function keyOfCall(index: number): string | undefined {
  return createOrderMock.mock.calls[index]?.[1];
}

describe('useCreateOrder', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stubSequentialKeys();
  });

  describe('double click (CRITERIO-1.3)', () => {
    it('sends one request when submit is called twice in the same tick', async () => {
      // GIVEN una petición que queda en vuelo
      const inFlight = deferred<ReturnType<typeof makeOrder>>();
      createOrderMock.mockReturnValue(inFlight.promise);
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });

      // WHEN se llama a submit dos veces de forma SÍNCRONA, dentro del mismo `act`.
      // No hay render entre las dos llamadas: `isPending` (y por tanto `disabled`)
      // aún no existe. Solo `inFlightRef` puede frenar la segunda.
      act(() => {
        result.current.submit(50);
        result.current.submit(50);
      });
      await act(async () => {
        inFlight.resolve(makeOrder());
      });
      await waitFor(() => expect(result.current.isPending).toBe(false));

      // THEN solo salió una petición
      expect(createOrderMock).toHaveBeenCalledTimes(1);
    });

    it('reports isPending while the request is in flight', async () => {
      // GIVEN una petición que queda en vuelo
      createOrderMock.mockReturnValue(deferred<ReturnType<typeof makeOrder>>().promise);
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });

      // WHEN se envía el pedido
      act(() => {
        result.current.submit(50);
      });

      // THEN isPending se activa
      await waitFor(() => expect(result.current.isPending).toBe(true));
    });

    it('ignores a second submit while the first is still pending', async () => {
      // GIVEN una petición en vuelo ya reflejada en el render
      const inFlight = deferred<ReturnType<typeof makeOrder>>();
      createOrderMock.mockReturnValue(inFlight.promise);
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });
      act(() => {
        result.current.submit(50);
      });
      await waitFor(() => expect(result.current.isPending).toBe(true));

      // WHEN llega otro clic con el estado ya renderizado
      act(() => {
        result.current.submit(50);
      });
      await act(async () => {
        inFlight.resolve(makeOrder());
      });
      await waitFor(() => expect(result.current.isPending).toBe(false));

      // THEN sigue habiendo una sola petición
      expect(createOrderMock).toHaveBeenCalledTimes(1);
    });

    it('accepts a new submit once the previous one has finished', async () => {
      // GIVEN un primer pedido ya completado
      createOrderMock.mockResolvedValue(makeOrder());
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });
      await act(async () => {
        result.current.submit(10);
      });
      await waitFor(() => expect(result.current.lastOrder).toBeDefined());

      // WHEN el gerente hace un segundo pedido
      await act(async () => {
        result.current.submit(20);
      });
      await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2));

      // THEN el bloqueo se liberó y la segunda petición salió
      expect(createOrderMock).toHaveBeenLastCalledWith(20, expect.any(String));
    });
  });

  describe('Idempotency-Key', () => {
    it('sends the generated key together with the quantity', async () => {
      // GIVEN la API disponible
      createOrderMock.mockResolvedValue(makeOrder());
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });

      // WHEN se envía un pedido
      await act(async () => {
        result.current.submit(50);
      });
      await waitFor(() => expect(result.current.lastOrder).toBeDefined());

      // THEN createOrder recibe la cantidad y la clave generada
      expect(createOrderMock).toHaveBeenCalledWith(50, 'key-1');
    });

    it('reuses the same key when retrying after a failure', async () => {
      // GIVEN un primer intento que falla y un segundo que funciona
      createOrderMock
        .mockRejectedValueOnce(new Error('No hay conexión con el restaurante.'))
        .mockResolvedValueOnce(makeOrder());
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });
      await act(async () => {
        result.current.submit(50);
      });
      await waitFor(() => expect(result.current.isError).toBe(true));

      // WHEN el gerente reintenta
      await act(async () => {
        result.current.submit(50);
      });
      await waitFor(() => expect(result.current.lastOrder).toBeDefined());

      // THEN ambas peticiones llevan la MISMA clave (el backend deduplica)
      expect(keyOfCall(1)).toBe(keyOfCall(0));
    });

    it('generates a fresh key for a new order after a success', async () => {
      // GIVEN un primer pedido exitoso
      createOrderMock.mockResolvedValue(makeOrder());
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });
      await act(async () => {
        result.current.submit(10);
      });
      await waitFor(() => expect(result.current.lastOrder).toBeDefined());

      // WHEN se hace un pedido distinto
      await act(async () => {
        result.current.submit(20);
      });
      await waitFor(() => expect(createOrderMock).toHaveBeenCalledTimes(2));

      // THEN la clave es otra: no se confunde con el pedido anterior
      expect(keyOfCall(1)).not.toBe(keyOfCall(0));
    });
  });

  describe('result handling', () => {
    it('exposes the order returned by the API', async () => {
      // GIVEN la API responde con un pedido
      const order = makeOrder({ orderId: 'order-77', quantity: 50, status: 'PENDING' });
      createOrderMock.mockResolvedValue(order);
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });

      // WHEN se envía
      await act(async () => {
        result.current.submit(50);
      });

      // THEN lastOrder expone el pedido creado
      await waitFor(() => expect(result.current.lastOrder).toEqual(order));
    });

    it('invalidates the dashboard query after a successful order', async () => {
      // GIVEN un cliente observado y la API disponible
      const client = createTestQueryClient();
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      createOrderMock.mockResolvedValue(makeOrder());
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper(client) });

      // WHEN el pedido se crea
      await act(async () => {
        result.current.submit(50);
      });

      // THEN el dashboard se refresca sin esperar al siguiente ciclo
      await waitFor(() =>
        expect(invalidate).toHaveBeenCalledWith({ queryKey: DASHBOARD_QUERY_KEY }),
      );
    });

    it('exposes the failure as a readable message', async () => {
      // GIVEN la API falla con un mensaje ya traducido
      createOrderMock.mockRejectedValue(new Error('No hay conexión con el restaurante.'));
      const { result } = renderHook(() => useCreateOrder(), { wrapper: createWrapper() });

      // WHEN se envía
      await act(async () => {
        result.current.submit(50);
      });

      // THEN el mensaje queda disponible para la interfaz
      await waitFor(() =>
        expect(result.current.errorMessage).toBe('No hay conexión con el restaurante.'),
      );
    });
  });
});
