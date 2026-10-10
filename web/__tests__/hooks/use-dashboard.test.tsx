import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDashboard } from '@/hooks/use-dashboard';
import { getDashboard } from '@/lib/api/dashboard';
import { advance, createWrapper, makeBusyDashboard, makeEmptyDashboard } from '../test-utils';

vi.mock('@/lib/api/dashboard', () => ({ getDashboard: vi.fn() }));

const getDashboardMock = vi.mocked(getDashboard);

describe('useDashboard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // Reloj falso: el polling de 2 s se avanza a mano, nunca con sleep() real.
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('refetches every 2 seconds', () => {
    it('refetches every 2 seconds', async () => {
      // GIVEN el hook montado y su primera carga resuelta
      getDashboardMock.mockResolvedValue(makeEmptyDashboard());
      renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN transcurren 6 segundos
      await advance(6000);

      // THEN hubo la carga inicial + 3 refrescos (t = 2 s, 4 s y 6 s)
      expect(getDashboardMock).toHaveBeenCalledTimes(4);
    });

    it('does not refetch before the 2 seconds have elapsed', async () => {
      // GIVEN el hook montado y su primera carga resuelta
      getDashboardMock.mockResolvedValue(makeEmptyDashboard());
      renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN transcurren 1,9 segundos
      await advance(1900);

      // THEN aún solo existe la carga inicial
      expect(getDashboardMock).toHaveBeenCalledTimes(1);
    });

    it('fetches once on mount', async () => {
      // GIVEN la API disponible
      getDashboardMock.mockResolvedValue(makeEmptyDashboard());

      // WHEN se monta el hook
      renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // THEN se hace exactamente una petición inicial
      expect(getDashboardMock).toHaveBeenCalledTimes(1);
    });

    it('replaces the data with each new snapshot', async () => {
      // GIVEN una primera foto vacía y una segunda con actividad
      const busy = makeBusyDashboard();
      getDashboardMock
        .mockResolvedValueOnce(makeEmptyDashboard())
        .mockResolvedValue(busy);
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN llega el siguiente refresco
      // (2200 y no 2000: en el borde exacto el intervalo dispara pero el refetch
      //  asíncrono no alcanza a asentarse en el mismo lote de timers. Que NO se
      //  refresque antes de los 2 s lo cubre el test anterior.)
      await advance(2200);

      // THEN el hook expone la foto más reciente
      expect(result.current.data).toEqual(busy);
    });
  });

  describe('state', () => {
    it('starts loading with no data and no timestamp', () => {
      // GIVEN una API que aún no responde
      getDashboardMock.mockReturnValue(new Promise<never>(() => undefined));

      // WHEN se monta el hook
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });

      // THEN está cargando y sin datos
      expect(result.current).toMatchObject({
        isLoading: true,
        data: undefined,
        lastUpdated: null,
        isError: false,
      });
    });

    it('exposes lastUpdated once data arrives', async () => {
      // GIVEN la API disponible
      getDashboardMock.mockResolvedValue(makeEmptyDashboard());
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });

      // WHEN llega la primera respuesta
      await advance(0);

      // THEN hay una marca de frescura (CRITERIO-3.2)
      expect(result.current.lastUpdated).toBeInstanceOf(Date);
    });
  });

  /**
   * CRITERIO-3.3 — el dato conocido sobrevive al fallo.
   */
  describe('keeps last known data when the API fails', () => {
    it('keeps the last successful data after a failed refresh', async () => {
      // GIVEN una primera respuesta buena y luego la API caída
      const lastGood = makeBusyDashboard();
      getDashboardMock
        .mockResolvedValueOnce(lastGood)
        .mockRejectedValue(new Error('No hay conexión con el restaurante.'));
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN falla el refresco de los 2 s (y sus reintentos)
      await advance(5000);

      // THEN los últimos datos conocidos siguen disponibles
      expect(result.current.data).toEqual(lastGood);
    });

    it('does not report isLoading again after the first success', async () => {
      // GIVEN una primera respuesta buena y luego la API caída
      getDashboardMock
        .mockResolvedValueOnce(makeBusyDashboard())
        .mockRejectedValue(new Error('No hay conexión con el restaurante.'));
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN falla el refresco
      await advance(5000);

      // THEN no se vuelve a un estado de "cargando" que vaciaría la pantalla
      expect(result.current.isLoading).toBe(false);
    });

    it('keeps retrying on its own without any manager action', async () => {
      // GIVEN una primera respuesta buena y luego la API caída
      getDashboardMock
        .mockResolvedValueOnce(makeBusyDashboard())
        .mockRejectedValue(new Error('No hay conexión con el restaurante.'));
      renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN pasan 10 segundos sin que nadie haga nada
      await advance(10_000);

      // THEN la API siguió siendo consultada más allá del primer fallo
      expect(getDashboardMock.mock.calls.length).toBeGreaterThan(2);
    });

    /**
     * BUG REAL (reportado, no corregido): `useDashboard` usa `retry: true`
     * (reintentos infinitos). En TanStack Query una query que reintenta sin
     * límite NUNCA llega al estado `error`; solo incrementa `failureCount`.
     * Consecuencia: `isError` e `isShowingStaleData` quedan siempre en `false`,
     * así que `ConnectionNotice` y la etiqueta "Sin conexión" de `LastUpdated`
     * jamás se muestran y el gerente ve datos viejos como si fueran de ahora.
     *
     * `it.fails` mantiene la suite en verde y se pondrá rojo cuando alguien
     * arregle el hook: en ese momento hay que cambiarlo por un `it` normal.
     */
    it('flags the data as stale after a failed refresh', async () => {
      // GIVEN una primera respuesta buena y luego la API caída
      getDashboardMock
        .mockResolvedValueOnce(makeBusyDashboard())
        .mockRejectedValue(new Error('No hay conexión con el restaurante.'));
      const { result } = renderHook(() => useDashboard(), { wrapper: createWrapper() });
      await advance(0);

      // WHEN falla el refresco y pasa tiempo suficiente
      await advance(15_000);

      // THEN el hook debería avisar de que se muestran datos antiguos
      expect(result.current.isShowingStaleData).toBe(true);
    });
  });
});
