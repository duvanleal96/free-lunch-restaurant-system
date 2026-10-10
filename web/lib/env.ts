/**
 * Único punto donde se leen las variables de entorno públicas.
 * La URL del backend NUNCA se escribe a mano en el código.
 */

function readEnv(value: string | undefined): string {
  return (value ?? '').trim().replace(/\/+$/, '');
}

/** Base del servicio `orders` (pedidos, dashboard, inventario, compras, recetas). */
export const API_BASE_URL = readEnv(process.env.NEXT_PUBLIC_API_URL);

/** Base del servicio `ai-insights`. Si no se define, comparte base con `orders`. */
export const AI_BASE_URL = readEnv(process.env.NEXT_PUBLIC_AI_API_URL) || API_BASE_URL;

/**
 * Modo demo: simula la jornada completa en el navegador.
 * Se activa explícitamente con la variable, o de forma implícita cuando todavía
 * no hay backend configurado, para que el dashboard nunca quede en blanco.
 */
export const USE_MOCK =
  process.env.NEXT_PUBLIC_USE_MOCK === 'true' ||
  (process.env.NEXT_PUBLIC_USE_MOCK !== 'false' && API_BASE_URL === '');

/** Solo para demostrar la degradación del panel de IA (CRITERIO-4.4). */
export const MOCK_AI_FAIL = process.env.NEXT_PUBLIC_MOCK_AI_FAIL === 'true';

/** Intervalo de refresco del dashboard en milisegundos (ADR-0006). */
export const DASHBOARD_REFETCH_INTERVAL_MS = 2000;
