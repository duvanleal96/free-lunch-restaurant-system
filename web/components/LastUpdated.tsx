'use client';

import { useEffect, useState } from 'react';
import { formatRelative, formatTime } from '@/lib/format';
import { cx } from '@/lib/format';

export interface LastUpdatedProps {
  /** Momento del último dato recibido con éxito. */
  readonly at: Date | null;
  /** Hubo un fallo y lo que se ve es la última foto conocida (CRITERIO-3.3). */
  readonly isStale?: boolean;
}

/**
 * CRITERIO-3.2 — indicador de frescura. El gerente necesita saber si lo que ve
 * es de ahora mismo o quedó congelado, para confiar en el dato.
 */
export function LastUpdated({ at, isStale = false }: LastUpdatedProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  if (!at) {
    return (
      <p className="text-xs text-slate-500" aria-live="polite">
        Conectando con el restaurante…
      </p>
    );
  }

  return (
    <p
      className={cx('flex items-center gap-2 text-xs', isStale ? 'text-amber-700' : 'text-slate-500')}
      aria-live="polite"
    >
      <span
        className={cx(
          'inline-block h-2 w-2 shrink-0 rounded-full',
          isStale ? 'bg-amber-500' : 'animate-pulse bg-emerald-500',
        )}
        aria-hidden="true"
      />
      <span>
        {isStale ? 'Sin conexión. Último dato' : 'Actualizado'} {formatRelative(at, now)}
        <span className="hidden sm:inline"> · {formatTime(at)}</span>
      </span>
    </p>
  );
}
