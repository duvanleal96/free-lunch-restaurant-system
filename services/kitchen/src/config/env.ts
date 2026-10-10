import { csv, loadEnv } from '@restaurant/platform';
import { z } from 'zod';

const EnvSchema = z.object({
  SERVICE_NAME: z.string().default('kitchen'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  AWS_REGION: z.string().default('us-east-1'),

  DISHES_TABLE: z.string().min(1),
  IDEMPOTENCY_TABLE: z.string().min(1),

  /** Topología de producción: topic SNS FIFO de fan-out (ADR-0002, infra/lib). */
  EVENTS_TOPIC_ARN: z.string().optional(),
  /** Cola que consume este servicio: necesaria para el backoff por visibility timeout. */
  INBOUND_QUEUE_URL: z.string().default(''),

  /** Fallback local: destino directo de `DishCreated`. */
  WAREHOUSE_QUEUE_URL: csv,
  /** Fallback local: destino directo de `DishDelivered` y `DishFailed`. */
  ORDERS_QUEUE_URL: csv,

  DYNAMO_ENDPOINT: z.string().optional(),
  SQS_ENDPOINT: z.string().optional(),
  SNS_ENDPOINT: z.string().optional(),
});

export type KitchenEnv = z.infer<typeof EnvSchema>;

export const loadKitchenEnv = (source: NodeJS.ProcessEnv = process.env): KitchenEnv =>
  loadEnv(EnvSchema, source);

export const GSI = Object.freeze({ byOrder: 'byOrder', byStatus: 'byStatus' });
