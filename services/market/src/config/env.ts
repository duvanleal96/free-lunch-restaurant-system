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
  SERVICE_NAME: z.string().default('market'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  AWS_REGION: z.string().default('us-east-1'),

  PURCHASES_TABLE: z.string().min(1),
  IDEMPOTENCY_TABLE: z.string().min(1),
  /** Solo lectura: releer el stock antes de comprar (CRITERIO-2.7). */
  INVENTORY_TABLE: z.string().min(1),

  /** Topología de producción: topic SNS FIFO de fan-out (ADR-0002, infra/lib). */
  EVENTS_TOPIC_ARN: z.string().optional(),
  /** Cola que consume este servicio: necesaria para el backoff por visibility timeout. */
  INBOUND_QUEUE_URL: z.string().default(''),

  /** Fallback local: destino directo de `IngredientsPurchased` y `PurchaseFailed`. */
  WAREHOUSE_QUEUE_URL: csv,

  MARKET_API_BASE_URL: z
    .string()
    .default('https://recruitment.alegra.com/api/farmers-market'),
  MARKET_TIMEOUT_MS: numeric(5_000),
  /** Nombre que usa `infra/lib/services-stack.ts`. CRITERIO-2.4: 3 intentos. */
  MARKET_MAX_RETRIES: numeric(3),
  /** Nombre que usa `infra/lib/services-stack.ts`. CRITERIO-2.4: 30 s abierto. */
  MARKET_CIRCUIT_BREAKER_MS: numeric(30_000),
  CIRCUIT_FAILURE_THRESHOLD: numeric(3),
  REQUEUE_AFTER_ATTEMPTS: numeric(2),

  DYNAMO_ENDPOINT: z.string().optional(),
  SQS_ENDPOINT: z.string().optional(),
  SNS_ENDPOINT: z.string().optional(),
});

export type MarketEnv = z.infer<typeof EnvSchema>;

export const loadMarketEnv = (source: NodeJS.ProcessEnv = process.env): MarketEnv =>
  loadEnv(EnvSchema, source);
