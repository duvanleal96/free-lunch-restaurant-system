import type { ReactNode } from 'react';

export interface EmptyStateProps {
  /** Qué falta, en lenguaje llano. */
  readonly title: string;
  /** Qué hacer para que deje de estar vacío (CRITERIO-3.4). */
  readonly hint: string;
  readonly icon?: ReactNode;
}

/**
 * CRITERIO-3.4: ningún bloque se queda en blanco. Siempre se explica
 * qué significa que esté vacío y qué puede hacer el gerente.
 */
export function EmptyState({ title, hint, icon }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-slate-50/60 px-4 py-8 text-center">
      {icon ? <div className="text-slate-400">{icon}</div> : null}
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      <p className="max-w-sm text-sm text-slate-500">{hint}</p>
    </div>
  );
}
