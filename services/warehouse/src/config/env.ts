import { csv, loadEnv } from '@restaurant/platform';
import { z } from 'zod';

const numeric = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((value) => {
      const parsed = Number(value ?? fallback);
      return Number.isFinite(parsed) ? parsed : fallback;
    });

const EnvSchema = z.object({
  SERVICE_NAME: z.string().default('warehouse'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  AWS_REGION: z.string().default('us-east-1'),

  INVENTORY_TABLE: z.string().min(1),
  IDEMPOTENCY_TABLE: z.string().min(1),

  /** Topología de producción: topic SNS FIFO de fan-out (ADR-0002, infra/lib). */
  EVENTS_TOPIC_ARN: z.string().optional(),
  /** Cola que consume este servicio: necesaria para el backoff por visibility timeout. */
  INBOUND_QUEUE_URL: z.string().default(''),

  /** Fallback local: destino directo de `IngredientsReserved`. */
  KITCHEN_QUEUE_URL: csv,
  /** Fallback local: destino directo de `IngredientsShortage`. */
  MARKET_QUEUE_URL: csv,

  /**
   * Intentos de reserva tras los cuales el plato se da por fallido.
   * `0` = ilimitado, que es el valor por defecto porque RN-08 exige que la falta de
   * stock NUNCA haga fallar un plato.
   */
  MAX_RESERVE_ATTEMPTS: numeric(0),
  /**
   * A partir de este número de recepciones, en vez de devolver el mensaje a la cola se
   * republica uno nuevo: así el contador `ApproximateReceiveCount` se reinicia y un
   * plato en espera legítima nunca termina en la DLQ (RN-08, RN-11).
   */
  REQUEUE_AFTER_ATTEMPTS: numeric(2),

  DYNAMO_ENDPOINT: z.string().optional(),
  SQS_ENDPOINT: z.string().optional(),
  SNS_ENDPOINT: z.string().optional(),
});

export type WarehouseEnv = z.infer<typeof EnvSchema>;

export const loadWarehouseEnv = (source: NodeJS.ProcessEnv = process.env): WarehouseEnv =>
  loadEnv(EnvSchema, source);
