import { RECIPE_BY_ID, type DishResponse } from '@restaurant/contracts';
import { EmptyState } from '@/components/EmptyState';
import { StatusBadge } from '@/components/StatusBadge';
import { IconChef } from '@/components/icons';

export interface DishesInProgressProps {
  readonly dishes: readonly DishResponse[];
}

/** Bloque 1 de HU-03: qué está cocinando la cocina ahora mismo. */
export function DishesInProgress({ dishes }: DishesInProgressProps) {
  if (dishes.length === 0) {
    return (
      <EmptyState
        icon={<IconChef className="h-8 w-8" />}
        title="La cocina está libre."
        hint="Aún no hay platos en preparación. Presiona «Pedir platos» para comenzar la jornada."
      />
    );
  }

  return (
    <ul className="flex flex-col divide-y divide-slate-100">
      {dishes.map((dish) => {
        const recipe = RECIPE_BY_ID.get(dish.recipeId);
        return (
          <li key={dish.dishId} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-slate-800">
                {recipe?.name ?? 'Plato del día'}
              </p>
              <p className="text-xs text-slate-500">
                {dish.attempts > 1
                  ? `Reintentando conseguir ingredientes (intento ${dish.attempts})`
                  : 'Siguiendo su receta'}
              </p>
            </div>
            <StatusBadge kind="dish" status={dish.status} />
          </li>
        );
      })}
    </ul>
  );
}
