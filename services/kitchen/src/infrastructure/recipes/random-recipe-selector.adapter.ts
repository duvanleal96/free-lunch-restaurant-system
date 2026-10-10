import { RECIPES, type Recipe } from '@restaurant/contracts';
import type { RandomSource } from '@restaurant/platform';
import type { RecipeSelector } from '../../domain/ports/recipe-selector.port.js';

/**
 * RN-03 — selección aleatoria uniforme entre las 6 recetas.
 * La fuente de azar se inyecta: en tests es una secuencia fija (ADR-0003).
 */
export class RandomRecipeSelector implements RecipeSelector {
  public constructor(
    private readonly random: RandomSource,
    private readonly catalog: readonly Recipe[] = RECIPES,
  ) {}

  public select(): Recipe {
    const index = Math.floor(this.random.next() * this.catalog.length) % this.catalog.length;
    const recipe = this.catalog[index] ?? this.catalog[0];
    if (!recipe) throw new Error('El catálogo de recetas está vacío');
    return recipe;
  }
}

/** Adaptador de test: devuelve las recetas en el orden indicado, sin azar. */
export class ScriptedRecipeSelector implements RecipeSelector {
  private index = 0;

  public constructor(private readonly sequence: readonly Recipe[]) {}

  public select(): Recipe {
    const recipe = this.sequence[this.index % this.sequence.length];
    this.index += 1;
    if (!recipe) throw new Error('La secuencia de recetas está vacía');
    return recipe;
  }
}
