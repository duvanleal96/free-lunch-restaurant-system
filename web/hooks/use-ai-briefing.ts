'use client';

import { useQuery } from '@tanstack/react-query';
import type { BriefingResponse } from '@restaurant/contracts';
import { getBriefing } from '@/lib/api/ai';

export interface UseAiBriefingResult {
  readonly briefing: BriefingResponse | undefined;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly isFetching: boolean;
  readonly refresh: () => void;
}

/**
 * CRITERIO-4.4 — degradación elegante.
 *
 * El briefing vive en su propia query, aislada de la del dashboard: si la IA
 * responde 503, se queda sin cuota o tarda demasiado, el error se queda dentro
 * de este hook y los cinco bloques operativos siguen funcionando al 100 %.
 * Nunca lanza hacia un error boundary (`throwOnError: false`) y no reintenta
 * de forma agresiva para no gastar cuota.
 */
export function useAiBriefing(): UseAiBriefingResult {
  const query = useQuery({
    queryKey: ['ai', 'briefing'],
    queryFn: getBriefing,
    // El backend cachea 60 s (CRITERIO-4.1); el cliente respeta esa ventana.
    staleTime: 60_000,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    retry: 1,
    retryDelay: 3000,
    throwOnError: false,
  });

  return {
    briefing: query.data,
    isLoading: query.isPending,
    isError: query.isError,
    isFetching: query.isFetching,
    refresh: () => {
      void query.refetch();
    },
  };
}
