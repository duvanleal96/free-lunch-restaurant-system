'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { DashboardResponse } from '@restaurant/contracts';
import { getDashboard } from '@/lib/api/dashboard';
import { DASHBOARD_REFETCH_INTERVAL_MS } from '@/lib/env';

export const DASHBOARD_QUERY_KEY = ['dashboard'] as const;

export interface UseDashboardResult {
  readonly data: DashboardResponse | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  /** Momento del último dato recibido con éxito: indicador de frescura (CRITERIO-3.2). */
  readonly lastUpdated: Date | null;
  /**
   * CRITERIO-3.3: hubo un fallo pero seguimos mostrando los últimos datos conocidos.
   * El reintento es automático; el gerente no tiene que hacer nada.
   */
  readonly isShowingStaleData: boolean;
  readonly refetch: () => void;
}

/**
 * Tiempo real por polling de 2 s sobre el endpoint agregado (ADR-0006).
 * `keepPreviousData` evita el parpadeo entre refrescos y conserva en pantalla
 * la última foto buena cuando la API falla.
 */
export function useDashboard(): UseDashboardResult {
  const query = useQuery({
    queryKey: DASHBOARD_QUERY_KEY,
    queryFn: getDashboard,
    refetchInterval: DASHBOARD_REFETCH_INTERVAL_MS,
    // El polling se pausa cuando la pestaña pierde el foco (ADR-0006, consecuencias).
    refetchIntervalInBackground: false,
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 5 * 60_000,
    // CRITERIO-3.3 pide DOS cosas a la vez: que se muestre un aviso comprensible
    // Y que el reintento sea automático. Un `retry: true` (infinito) cumple la
    // segunda pero rompe la primera: la query nunca entra en estado de error, así
    // que `isError` jamás es true y el aviso no llega a renderizarse nunca.
    // Con un tope finito la query sí marca error tras ~3 s de fallos -> aparece el
    // aviso; y el `refetchInterval` de 2 s sigue reintentando solo, sin que el
    // gerente tenga que hacer nada.
    retry: 2,
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 10_000),
  });

  return {
    data: query.data,
    isLoading: query.isPending,
    isError: query.isError,
    lastUpdated: query.dataUpdatedAt > 0 ? new Date(query.dataUpdatedAt) : null,
    isShowingStaleData: query.isError && query.data !== undefined,
    refetch: () => {
      void query.refetch();
    },
  };
}
