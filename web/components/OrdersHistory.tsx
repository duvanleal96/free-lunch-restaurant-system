import type { OrderResponse } from '@restaurant/contracts';
import { formatNumber, formatTime } from '@/lib/format';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { IconInbox } from '@/components/icons';

export interface OrdersHistoryProps {
  readonly orders: readonly OrderResponse[];
}

/** Bloque 4 de HU-03: historial de pedidos, con el avance de cada uno. */
export function OrdersHistory({ orders }: OrdersHistoryProps) {
  if (orders.length === 0) {
    return (
      <EmptyState
        icon={<IconInbox className="h-8 w-8" />}
        title="Aún no hay pedidos."
        hint="Presiona «Pedir platos» para comenzar. Aquí quedará el registro de cada pedido y cuántos platos se entregaron."
      />
    );
  }

  return (
    <ul className="flex flex-col gap-3">
      {orders.map((order) => {
        const progress = order.quantity > 0 ? (order.deliveredCount / order.quantity) * 100 : 0;
        return (
          <li key={order.orderId} className="rounded-lg border border-slate-200 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-sm font-semibold text-slate-800">
                  {formatNumber(order.quantity)} platos
                </p>
                <p className="text-xs text-slate-500">Pedido de las {formatTime(order.createdAt)}</p>
              </div>
              <StatusBadge kind="order" status={order.status} />
            </div>

            <div
              className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-200"
              role="progressbar"
              aria-valuenow={order.deliveredCount}
              aria-valuemin={0}
              aria-valuemax={order.quantity}
              aria-label={`Platos entregados del pedido de las ${formatTime(order.createdAt)}`}
            >
              <div
                className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                style={{ width: `${Math.min(100, progress)}%` }}
              />
            </div>

            <p className="mt-1.5 text-xs text-slate-600">
              {formatNumber(order.deliveredCount)} de {formatNumber(order.quantity)} platos
              entregados
              {order.failedCount > 0
                ? ` · ${formatNumber(order.failedCount)} no se pudieron preparar`
                : ''}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
