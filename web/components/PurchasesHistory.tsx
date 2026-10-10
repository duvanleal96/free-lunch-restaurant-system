import type { PurchaseResponse } from '@restaurant/contracts';
import { INGREDIENT_LABEL_ES, PURCHASE_STATUS_HINT_ES } from '@/lib/labels';
import { formatDuration, formatTime } from '@/lib/format';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { IconCart } from '@/components/icons';

export interface PurchasesHistoryProps {
  readonly purchases: readonly PurchaseResponse[];
}

/**
 * Bloque 3 de HU-03: historial de compras en la plaza, exitosas y fallidas (RN-09).
 * Una compra fallida no es un error del gerente: se explica que el sistema reintenta solo.
 */
export function PurchasesHistory({ purchases }: PurchasesHistoryProps) {
  if (purchases.length === 0) {
    return (
      <EmptyState
        icon={<IconCart className="h-8 w-8" />}
        title="Todavía no hemos ido a la plaza."
        hint="Cuando falte algún ingrediente en la bodega, el sistema lo compra solo y aquí verás cada compra."
      />
    );
  }

  return (
    <ul className="flex flex-col divide-y divide-slate-100">
      {purchases.map((purchase) => (
        <li key={purchase.purchaseId} className="flex flex-col gap-1.5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-slate-800">
              {INGREDIENT_LABEL_ES[purchase.ingredient]}
              <span className="ml-2 text-xs font-normal text-slate-500">
                se pidieron {purchase.quantityRequested} · llegaron {purchase.quantitySold}
              </span>
            </p>
            <StatusBadge kind="purchase" status={purchase.status} />
          </div>
          <p className="text-xs text-slate-500">
            {PURCHASE_STATUS_HINT_ES[purchase.status]}{' '}
            <span className="whitespace-nowrap text-slate-400">
              {formatTime(purchase.createdAt)} · tardó {formatDuration(purchase.latencyMs)}
            </span>
          </p>
        </li>
      ))}
    </ul>
  );
}
