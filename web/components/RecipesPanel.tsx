import type { Recipe } from '@restaurant/contracts';
import { INGREDIENT_LABEL_ES } from '@/lib/labels';
import { EmptyState } from '@/components/EmptyState';
import { IconRecipe } from '@/components/icons';

export interface RecipesPanelProps {
  readonly recipes: readonly Recipe[];
}

/** Bloque 5 de HU-03: las 6 recetas con sus ingredientes. */
export function RecipesPanel({ recipes }: RecipesPanelProps) {
  if (recipes.length === 0) {
    return (
      <EmptyState
        icon={<IconRecipe className="h-8 w-8" />}
        title="No pudimos cargar el recetario."
        hint="Las recetas son fijas; en cuanto haya conexión volverán a aparecer aquí."
      />
    );
  }

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {recipes.map((recipe) => (
        <li key={recipe.recipeId} className="rounded-lg border border-slate-200 p-3">
          <h3 className="text-sm font-semibold text-slate-800">{recipe.name}</h3>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {recipe.ingredients.map((item) => (
              <li
                key={item.ingredient}
                className="rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-700"
              >
                {INGREDIENT_LABEL_ES[item.ingredient]}
                <span className="ml-1 font-semibold text-slate-900">×{item.quantity}</span>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
