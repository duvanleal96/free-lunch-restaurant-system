import { z } from 'zod';

/**
 * Configuración siempre desde el entorno y validada con Zod al arrancar (fail fast).
 * Si falta una variable, la Lambda falla en el cold start, no a mitad de una saga.
 */
export const loadEnv = <S extends z.ZodTypeAny>(
  schema: S,
  source: NodeJS.ProcessEnv = process.env,
): z.infer<S> => {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Configuración de entorno inválida → ${detail}`);
  }
  return parsed.data as z.infer<S>;
};

/** Lista separada por comas → array de destinos de enrutamiento de eventos. */
export const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
