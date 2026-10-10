import { INGREDIENTS, DishStatusSchema } from '@restaurant/contracts';

/**
 * Catálogo CERRADO de herramientas del copiloto. Todas son de SOLO LECTURA.
 * No existe consulta libre ni herramienta de escritura: el peor resultado posible
 * de una inyección de prompt es leer datos ya públicos en el dashboard (CRITERIO-4.5).
 */
export const READ_ONLY_TOOL_NAMES = [
  'getInventory',
  'getOrdersSummary',
  'getPurchaseHistory',
  'getRecipes',
  'getDishStatus',
] as const;

export type ReadOnlyToolName = (typeof READ_ONLY_TOOL_NAMES)[number];

export interface ToolParameter {
  readonly name: string;
  readonly description: string;
  readonly allowedValues?: readonly string[];
}

export interface ToolDefinition {
  readonly name: ReadOnlyToolName;
  readonly description: string;
  /** Todos los parámetros son opcionales y escalares de tipo string. */
  readonly parameters: readonly ToolParameter[];
}

export const READ_ONLY_TOOLS: readonly ToolDefinition[] = Object.freeze([
  {
    name: 'getInventory',
    description:
      'Devuelve el stock actual de cada uno de los 10 ingredientes en la bodega. Sin parámetros.',
    parameters: [],
  },
  {
    name: 'getOrdersSummary',
    description:
      'Devuelve los pedidos del gerente con su estado, cuántos platos pidió y cuántos se entregaron.',
    parameters: [
      {
        name: 'range',
        description: '"recent" para los últimos pedidos (por defecto) o "all" para todos.',
        allowedValues: ['recent', 'all'],
      },
    ],
  },
  {
    name: 'getPurchaseHistory',
    description:
      'Devuelve los intentos de compra en la plaza de mercado, exitosos y fallidos, con la cantidad vendida.',
    parameters: [
      {
        name: 'ingredient',
        description: 'Opcional. Filtra el historial por un ingrediente concreto.',
        allowedValues: INGREDIENTS,
      },
    ],
  },
  {
    name: 'getRecipes',
    description: 'Devuelve las 6 recetas fijas con los ingredientes y cantidades de cada una.',
    parameters: [],
  },
  {
    name: 'getDishStatus',
    description:
      'Devuelve cuántos platos hay en cada estado de preparación y el detalle de los que están en curso.',
    parameters: [
      {
        name: 'status',
        description: 'Opcional. Filtra por un estado concreto del plato.',
        allowedValues: DishStatusSchema.options,
      },
    ],
  },
]);

export function isReadOnlyToolName(name: string): name is ReadOnlyToolName {
  return (READ_ONLY_TOOL_NAMES as readonly string[]).includes(name);
}
