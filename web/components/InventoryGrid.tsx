import {
  INITIAL_STOCK_PER_INGREDIENT,
  type InventoryItemResponse,
} from '@restaurant/contracts';
import { INGREDIENT_LABEL_ES } from '@/lib/labels';
import { cx } from '@/lib/format';
import { EmptyState } from '@/components/EmptyState';
import { IconAlert, IconBox, IconCheck, IconHourglass } from '@/components/icons';

export interface InventoryGridProps {
  readonly items: readonly InventoryItemResponse[];
}

type Level = 'out' | 'low' | 'ok';

function levelOf(quantity: number): Level {
  if (quantity <= 0) return 'out';
  if (quantity <= 2) return 'low';
  return 'ok';
}

/** Color + ícono + texto: el nivel nunca se comunica solo con color. */
const LEVEL_STYLES: Readonly<Record<Level, { label: string; card: string; bar: string }>> = {
  out: {
    label: 'Agotado',
    card: 'border-rose-200 bg-rose-50',
    bar: 'bg-rose-500',
  },
  low: {
    label: 'Quedan pocas',
    card: 'border-amber-200 bg-amber-50',
    bar: 'bg-amber-500',
  },
  ok: {
    label: 'Suficiente',
    card: 'border-slate-200 bg-white',
    bar: 'bg-emerald-500',
  },
};

const LEVEL_ICONS = {
  out: IconAlert,
  low: IconHourglass,
  ok: IconCheck,
} as const;

/** Bloque 2 de HU-03: inventario de la bodega, ingrediente por ingrediente. */
export function InventoryGrid({ items }: InventoryGridProps) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<IconBox className="h-8 w-8" />}
        title="Todavía no podemos mostrar la bodega."
        hint="En cuanto el restaurante responda verás las unidades disponibles de cada ingrediente."
      />
    );
  }

  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((item) => {
        const level = levelOf(item.quantity);
        const styles = LEVEL_STYLES[level];
        const LevelIcon = LEVEL_ICONS[level];
        const fill = Math.min(100, (item.quantity / INITIAL_STOCK_PER_INGREDIENT) * 100);

        return (
          <li
            key={item.ingredient}
            className={cx('flex flex-col gap-2 rounded-lg border p-3', styles.card)}
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm font-medium text-slate-700">
                {INGREDIENT_LABEL_ES[item.ingredient]}
              </span>
              <span className="text-xl font-bold text-slate-900 tabular-nums">
                {item.quantity}
              </span>
            </div>

            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200"
              role="progressbar"
              aria-valuenow={item.quantity}
              aria-valuemin={0}
              aria-valuemax={INITIAL_STOCK_PER_INGREDIENT}
              aria-label={`Unidades de ${INGREDIENT_LABEL_ES[item.ingredient]}`}
            >
              <div
                className={cx('h-full rounded-full transition-all duration-500', styles.bar)}
                style={{ width: `${fill}%` }}
              />
            </div>

            <span
              className={cx(
                'inline-flex items-center gap-1 text-xs font-medium',
                level === 'out'
                  ? 'text-rose-700'
                  : level === 'low'
                    ? 'text-amber-800'
                    : 'text-slate-500',
              )}
            >
              <LevelIcon className="h-3.5 w-3.5 shrink-0" />
              {styles.label}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
