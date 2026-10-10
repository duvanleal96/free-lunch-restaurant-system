'use client';

import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { OrderResponse } from '@restaurant/contracts';
import { createOrder } from '@/lib/api/orders';
import { newIdempotencyKey } from '@/lib/api/http';
import { DASHBOARD_QUERY_KEY } from '@/hooks/use-dashboard';

export interface UseCreateOrderResult {
  readonly submit: (quantity: number) => void;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly errorMessage: string | null;
  readonly lastOrder: OrderResponse | undefined;
  readonly reset: () => void;
}

/**
 * Envío de pedidos a prueba de doble clic (CRITERIO-1.3). Tres barreras:
 *
 * 1. `isPending` deshabilita el botón mientras la petición está en vuelo.
 * 2. `inFlightRef` bloquea de forma SÍNCRONA, antes de cualquier render, el
 *    segundo clic que llegue en el mismo frame que el primero.
 * 3. `Idempotency-Key`: si aun así escaparan dos peticiones, ambas llevan la
 *    misma clave y el backend crea un solo pedido. La clave solo se renueva
 *    tras un envío exitoso; si falla, el reintento reutiliza la misma.
 */
export function useCreateOrder(): UseCreateOrderResult {
  const queryClient = useQueryClient();
  const inFlightRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);

  const mutation = useMutation({
    mutationFn: (quantity: number) => {
      idempotencyKeyRef.current ??= newIdempotencyKey();
      return createOrder(quantity, idempotencyKeyRef.current);
    },
    onSuccess: () => {
      idempotencyKeyRef.current = null;
      void queryClient.invalidateQueries({ queryKey: DASHBOARD_QUERY_KEY });
    },
    onSettled: () => {
      inFlightRef.current = false;
    },
    retry: false,
  });

  const { mutate } = mutation;

  const submit = useCallback(
    (quantity: number) => {
      if (inFlightRef.current) return;
      inFlightRef.current = true;
      mutate(quantity);
    },
    [mutate],
  );

  return {
    submit,
    isPending: mutation.isPending,
    isError: mutation.isError,
    errorMessage: mutation.error instanceof Error ? mutation.error.message : null,
    lastOrder: mutation.data,
    reset: mutation.reset,
  };
}
