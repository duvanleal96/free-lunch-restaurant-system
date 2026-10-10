import { OFFLINE_NOTICE_ES } from '@/lib/labels';
import { IconOffline } from '@/components/icons';

export interface ConnectionNoticeProps {
  /** Hay un fallo de conexión y en pantalla quedan los últimos datos conocidos. */
  readonly isVisible: boolean;
}

/**
 * CRITERIO-3.3 — aviso comprensible, sin jerga técnica y sin botones de acción:
 * el reintento es automático, el gerente no tiene que hacer nada.
 */
export function ConnectionNotice({ isVisible }: ConnectionNoticeProps) {
  if (!isVisible) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
    >
      <IconOffline className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
      <div>
        <p className="font-semibold">Perdimos la conexión por un momento</p>
        <p className="text-amber-800">{OFFLINE_NOTICE_ES}</p>
      </div>
    </div>
  );
}
