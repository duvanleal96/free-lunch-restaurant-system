import type { ComponentType, SVGProps } from 'react';
import {
  DISH_STATUS_LABEL_ES,
  ORDER_STATUS_LABEL_ES,
  type DishStatus,
  type OrderStatus,
  type PurchaseStatus,
} from '@restaurant/contracts';
import { PURCHASE_STATUS_LABEL_ES } from '@/lib/labels';
import { cx } from '@/lib/format';
import {
  IconAlert,
  IconCart,
  IconCheck,
  IconClock,
  IconHourglass,
  IconPot,
  IconRecipe,
} from '@/components/icons';

/**
 * Regla de accesibilidad del proyecto: todo estado se comunica con
 * COLOR + ÍCONO + TEXTO. Nunca solo con color.
 *
 * Las etiquetas en español vienen de `@restaurant/contracts`
 * (`DISH_STATUS_LABEL_ES`, `ORDER_STATUS_LABEL_ES`): no se duplican aquí.
 */

type IconComponent = ComponentType<SVGProps<SVGSVGElement>>;

interface Appearance {
  readonly label: string;
  readonly icon: IconComponent;
  readonly className: string;
}

const NEUTRAL = 'bg-slate-100 text-slate-700 ring-slate-200';
const INFO = 'bg-sky-50 text-sky-800 ring-sky-200';
const WARN = 'bg-amber-50 text-amber-900 ring-amber-200';
const BUSY = 'bg-violet-50 text-violet-800 ring-violet-200';
const OK = 'bg-emerald-50 text-emerald-800 ring-emerald-200';
const BAD = 'bg-rose-50 text-rose-800 ring-rose-200';

const DISH_APPEARANCE: Readonly<Record<DishStatus, { icon: IconComponent; className: string }>> = {
  PENDING: { icon: IconClock, className: NEUTRAL },
  RECIPE_ASSIGNED: { icon: IconRecipe, className: INFO },
  AWAITING_INGREDIENTS: { icon: IconHourglass, className: WARN },
  PURCHASING: { icon: IconCart, className: BUSY },
  PREPARING: { icon: IconPot, className: INFO },
  DELIVERED: { icon: IconCheck, className: OK },
  FAILED: { icon: IconAlert, className: BAD },
};

const ORDER_APPEARANCE: Readonly<Record<OrderStatus, { icon: IconComponent; className: string }>> =
  {
    PENDING: { icon: IconClock, className: NEUTRAL },
    IN_PROGRESS: { icon: IconPot, className: INFO },
    COMPLETED: { icon: IconCheck, className: OK },
    PARTIALLY_FAILED: { icon: IconAlert, className: WARN },
  };

const PURCHASE_APPEARANCE: Readonly<
  Record<PurchaseStatus, { icon: IconComponent; className: string }>
> = {
  SUCCESS: { icon: IconCheck, className: OK },
  NOT_AVAILABLE: { icon: IconHourglass, className: WARN },
  UPSTREAM_ERROR: { icon: IconAlert, className: BAD },
};

export type StatusBadgeProps =
  | { kind: 'dish'; status: DishStatus; className?: string }
  | { kind: 'order'; status: OrderStatus; className?: string }
  | { kind: 'purchase'; status: PurchaseStatus; className?: string };

function resolve(props: StatusBadgeProps): Appearance {
  switch (props.kind) {
    case 'dish':
      return { label: DISH_STATUS_LABEL_ES[props.status], ...DISH_APPEARANCE[props.status] };
    case 'order':
      return { label: ORDER_STATUS_LABEL_ES[props.status], ...ORDER_APPEARANCE[props.status] };
    case 'purchase':
      return {
        label: PURCHASE_STATUS_LABEL_ES[props.status],
        ...PURCHASE_APPEARANCE[props.status],
      };
  }
}

export function StatusBadge(props: StatusBadgeProps) {
  const { label, icon: GlyphIcon, className } = resolve(props);

  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset whitespace-nowrap',
        className,
        props.className,
      )}
    >
      <GlyphIcon className="h-3.5 w-3.5 shrink-0" />
      {label}
    </span>
  );
}
