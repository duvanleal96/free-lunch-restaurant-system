'use client';

import type { BriefingResponse } from '@restaurant/contracts';
import { INGREDIENT_LABEL_ES } from '@/lib/labels';
import { formatTime } from '@/lib/format';
import { IconAlert, IconRefresh, IconSparkles } from '@/components/icons';

export interface AiBriefingCardProps {
  readonly briefing: BriefingResponse | undefined;
  readonly isError: boolean;
  readonly isLoading?: boolean;
  readonly isFetching?: boolean;
  readonly onRefresh?: () => void;
}

/**
 * CRITERIO-4.4 — degradación elegante.
 *
 * Este componente es el único que sabe de la IA. Si el servicio está caído o
 * sin cuota, muestra un aviso en lenguaje llano y ofrece reintentar; el resto
 * del tablero no se entera. Nunca se muestra un código HTTP ni un stack trace.
 */
export function AiBriefingCard({
  briefing,
  isError,
  isLoading = false,
  isFetching = false,
  onRefresh,
}: AiBriefingCardProps) {
  if (isError) {
    return (
      <div className="flex flex-col gap-3 rounded-lg bg-slate-50 p-4 ring-1 ring-slate-200 ring-inset">
        <p className="flex items-start gap-2 text-sm text-slate-700">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <span>
            El asistente no está disponible en este momento. No pasa nada: el resto del tablero
            sigue funcionando con normalidad y los pedidos se siguen preparando.
          </span>
        </p>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isFetching}
            className="inline-flex w-fit items-center gap-2 rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-white disabled:opacity-50"
          >
            <IconRefresh className="h-4 w-4" />
            Volver a intentar
          </button>
        ) : null}
      </div>
    );
  }

  if (isLoading || !briefing) {
    return (
      <div className="flex flex-col gap-2" aria-busy="true" aria-live="polite">
        <div className="h-4 w-3/4 animate-pulse rounded bg-slate-200" />
        <div className="h-4 w-full animate-pulse rounded bg-slate-200" />
        <div className="h-4 w-2/3 animate-pulse rounded bg-slate-200" />
        <p className="text-xs text-slate-500">Preparando el resumen de la jornada…</p>
      </div>
    );
  }

  const { bottleneck } = briefing;
  const coverage = bottleneck ? Math.round(Math.min(1, bottleneck.criticality) * 100) : null;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-relaxed text-slate-700">{briefing.summary}</p>

      {bottleneck ? (
        <div className="rounded-lg bg-amber-50 p-3 ring-1 ring-amber-200 ring-inset">
          <p className="text-sm font-semibold text-amber-900">
            Ingrediente a vigilar: {INGREDIENT_LABEL_ES[bottleneck.ingredient]}
          </p>
          <p className="mt-1 text-sm text-amber-800">
            Quedan {bottleneck.stock} unidades y se esperan necesitar cerca de{' '}
            {Math.round(bottleneck.expectedDemand)} para los platos en preparación
            {coverage !== null ? `: alcanza para el ${coverage} %` : ''}. Si falta, el sistema lo
            compra solo en la plaza.
          </p>
        </div>
      ) : null}

      {briefing.recommendations.length > 0 ? (
        <ul className="flex flex-col gap-1.5">
          {briefing.recommendations.map((recommendation) => (
            <li key={recommendation} className="flex items-start gap-2 text-sm text-slate-700">
              <IconSparkles className="mt-0.5 h-4 w-4 shrink-0 text-orange-500" />
              {recommendation}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-slate-500">
          Resumen de las {formatTime(briefing.generatedAt)}
          {briefing.cached ? ' (guardado hace menos de un minuto)' : ''}
        </p>
        {onRefresh ? (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50"
          >
            <IconRefresh className="h-3.5 w-3.5" />
            {isFetching ? 'Actualizando…' : 'Actualizar'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
