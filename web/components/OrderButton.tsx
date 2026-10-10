'use client';

import { useId, useState, type FormEvent } from 'react';
import { MAX_DISHES_PER_ORDER, type OrderResponse } from '@restaurant/contracts';
import { formatNumber } from '@/lib/format';
import { IconAlert, IconCheck, IconMinus, IconPlus } from '@/components/icons';

export interface OrderButtonProps {
  readonly onSubmit: (quantity: number) => void;
  readonly isPending: boolean;
  readonly errorMessage?: string | null;
  readonly lastOrder?: OrderResponse | undefined;
}

const PRESETS = [10, 25, 50, 100] as const;
const MIN_DISHES = 1;

/**
 * CRITERIO-1.3 — botón a prueba de doble clic.
 *
 * En este componente la barrera es visual y de interacción: mientras hay un
 * envío en curso el botón queda `disabled` y con `aria-busy`, así que el
 * segundo clic ni siquiera dispara el evento. La barrera de datos
 * (`Idempotency-Key` + bloqueo síncrono) vive en `useCreateOrder`.
 *
 * El componente no llama a la red: recibe `onSubmit` y emite el evento.
 */
export function OrderButton({ onSubmit, isPending, errorMessage, lastOrder }: OrderButtonProps) {
  const [quantity, setQuantity] = useState<number>(25);
  const inputId = useId();

  const clamp = (value: number): number =>
    Math.min(MAX_DISHES_PER_ORDER, Math.max(MIN_DISHES, Math.trunc(value)));

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (isPending) return;
    onSubmit(clamp(quantity));
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-700">
          ¿Cuántos platos quieres preparar?
        </label>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setQuantity((current) => clamp(current - 5))}
            disabled={isPending || quantity <= MIN_DISHES}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-300 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Quitar cinco platos"
          >
            <IconMinus className="h-5 w-5" />
          </button>

          <input
            id={inputId}
            name="quantity"
            type="number"
            inputMode="numeric"
            min={MIN_DISHES}
            max={MAX_DISHES_PER_ORDER}
            step={1}
            value={quantity}
            disabled={isPending}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              setQuantity(Number.isNaN(parsed) ? MIN_DISHES : clamp(parsed));
            }}
            className="h-12 w-full min-w-0 rounded-lg border border-slate-300 px-3 text-center text-lg font-semibold text-slate-900 tabular-nums focus:border-orange-500 focus:ring-2 focus:ring-orange-200 focus:outline-none disabled:bg-slate-50"
          />

          <button
            type="button"
            onClick={() => setQuantity((current) => clamp(current + 5))}
            disabled={isPending || quantity >= MAX_DISHES_PER_ORDER}
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-slate-300 text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            aria-label="Agregar cinco platos"
          >
            <IconPlus className="h-5 w-5" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={isPending}
              onClick={() => setQuantity(preset)}
              className="rounded-full border border-slate-300 px-3 py-1.5 text-sm text-slate-600 transition hover:border-orange-400 hover:text-orange-700 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {preset} platos
            </button>
          ))}
        </div>
      </div>

      <button
        type="submit"
        disabled={isPending}
        aria-busy={isPending}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-lg bg-orange-600 px-4 text-base font-semibold text-white shadow-sm transition hover:bg-orange-700 focus:ring-4 focus:ring-orange-200 focus:outline-none disabled:cursor-not-allowed disabled:bg-orange-300"
      >
        {isPending ? (
          <>
            <span
              className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
              aria-hidden="true"
            />
            Enviando el pedido a la cocina…
          </>
        ) : (
          `Pedir ${formatNumber(quantity)} ${quantity === 1 ? 'plato' : 'platos'}`
        )}
      </button>

      <p className="text-xs text-slate-500">
        Puedes pedir entre 1 y {formatNumber(MAX_DISHES_PER_ORDER)} platos. La cocina asigna las
        recetas y consigue los ingredientes sola: no tienes que hacer nada más.
      </p>

      <div aria-live="polite" className="min-h-[1.25rem]">
        {errorMessage ? (
          <p className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800 ring-1 ring-rose-200 ring-inset">
            <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
            {errorMessage}
          </p>
        ) : lastOrder ? (
          <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 ring-1 ring-emerald-200 ring-inset">
            <IconCheck className="mt-0.5 h-4 w-4 shrink-0" />
            Pedido recibido: {formatNumber(lastOrder.quantity)} platos en camino. Sigue su avance
            en &laquo;Platos en preparación&raquo;.
          </p>
        ) : null}
      </div>
    </form>
  );
}
