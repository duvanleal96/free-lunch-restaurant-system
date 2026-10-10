'use client';

import { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * Estado de servidor: TanStack Query, una sola instancia por sesión del navegador.
 *
 * `throwOnError: false` es deliberado: un fallo de red o de la IA se maneja
 * dentro de cada bloque, nunca sube a un error boundary que tumbe la página
 * (CRITERIO-3.3, CRITERIO-4.4).
 */
export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            throwOnError: false,
            refetchOnWindowFocus: true,
            retry: 2,
          },
          mutations: { throwOnError: false },
        },
      }),
  );

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
