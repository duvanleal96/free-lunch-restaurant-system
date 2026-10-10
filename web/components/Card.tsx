import type { ReactNode } from 'react';
import { cx } from '@/lib/format';

export interface CardProps {
  readonly title: string;
  /** Una línea que explica para qué sirve el bloque, sin jerga técnica. */
  readonly description?: string;
  readonly icon?: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}

/** Contenedor común de los bloques del dashboard. Solo presentación. */
export function Card({ title, description, icon, aside, children, className }: CardProps) {
  return (
    <section
      className={cx(
        'flex flex-col rounded-xl border border-slate-200 bg-white shadow-sm',
        className,
      )}
      aria-label={title}
    >
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div className="flex items-start gap-3">
          {icon ? <span className="mt-0.5 text-slate-400">{icon}</span> : null}
          <div>
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            {description ? <p className="text-xs text-slate-500">{description}</p> : null}
          </div>
        </div>
        {aside ? <div className="shrink-0">{aside}</div> : null}
      </header>
      <div className="flex-1 px-4 py-4 sm:px-5">{children}</div>
    </section>
  );
}
