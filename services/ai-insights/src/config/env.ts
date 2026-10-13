import { z } from 'zod';

/** Trata "" como ausente: una variable vacía en Lambda equivale a no estar. */
const optionalString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

/**
 * Configuración del servicio. Nunca contiene la API key: solo la REFERENCIA
 * al parámetro de SSM (`GEMINI_API_KEY_PARAM`).
 */
export const EnvSchema = z.object({
  /** Nombre del parámetro SecureString en SSM Parameter Store. */
  GEMINI_API_KEY_PARAM: optionalString,
  /** Escotilla solo para desarrollo local. En AWS se usa SSM. */
  GEMINI_API_KEY: optionalString,
  GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(10_000),
  /** Intentos totales contra Gemini. El presupuesto debe caber en el timeout de la Lambda. */
  GEMINI_ATTEMPTS: z.coerce.number().int().min(1).max(5).default(2),
  GEMINI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(8_192).default(1_024),
  /** API pública del servicio `orders`. Única fuente de datos (database-per-service). */
  DASHBOARD_API_URL: optionalString,
  DASHBOARD_TIMEOUT_MS: z.coerce.number().int().positive().max(30_000).default(5_000),
  BRIEFING_CACHE_TTL_MS: z.coerce.number().int().nonnegative().default(60_000),
  AWS_REGION: z.string().min(1).default('us-east-1'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
});

export type Env = z.infer<typeof EnvSchema>;

export interface EnvLoadResult {
  readonly env: Env;
  /** Problemas de configuración. No se lanza nada: el servicio degrada a 503. */
  readonly issues: readonly string[];
}

const DEFAULTS: Env = EnvSchema.parse({});

/**
 * Valida la configuración sin lanzar. Un entorno mal configurado NO debe tumbar
 * la Lambda al importar el módulo: debe responder `503 AI_UNAVAILABLE` limpio.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): EnvLoadResult {
  const parsed = EnvSchema.safeParse(source);

  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    return { env: DEFAULTS, issues };
  }

  const issues: string[] = [];
  if (parsed.data.DASHBOARD_API_URL === undefined) {
    issues.push('DASHBOARD_API_URL: falta la URL de la API de orders.');
  }
  if (parsed.data.GEMINI_API_KEY_PARAM === undefined && parsed.data.GEMINI_API_KEY === undefined) {
    issues.push('GEMINI_API_KEY_PARAM: falta la referencia al parámetro SSM con la API key.');
  }
  return { env: parsed.data, issues };
}
