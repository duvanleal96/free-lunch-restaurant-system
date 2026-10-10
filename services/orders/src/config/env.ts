import { csv, loadEnv } from '@restaurant/platform';
import { z } from 'zod';

const EnvSchema = z.object({
  SERVICE_NAME: z.string().default('orders'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  AWS_REGION: z.string().default('us-east-1'),

  ORDERS_TABLE: z.string().min(1),
  IDEMPOTENCY_TABLE: z.string().min(1),
  /** Lectura de solo-lectura para el agregado del dashboard (HU-03). */
  DISHES_TABLE: z.string().min(1),
  INVENTORY_TABLE: z.string().min(1),
  PURCHASES_TABLE: z.string().min(1),

  /** Topología de producción: topic SNS FIFO de fan-out (ADR-0002, infra/lib). */
  EVENTS_TOPIC_ARN: z.string().optional(),
  /** Cola que consume este servicio: necesaria para el backoff por visibility timeout. */
  INBOUND_QUEUE_URL: z.string().default(''),

  /** Fallback local (LocalStack / docker-compose): destino directo de `OrderPlaced`. */
  KITCHEN_QUEUE_URL: csv,

  DYNAMO_ENDPOINT: z.string().optional(),
  SQS_ENDPOINT: z.string().optional(),
  SNS_ENDPOINT: z.string().optional(),
});

export type OrdersEnv = z.infer<typeof EnvSchema>;

export const loadOrdersEnv = (source: NodeJS.ProcessEnv = process.env): OrdersEnv =>
  loadEnv(EnvSchema, source);

export const GSI = Object.freeze({
  ordersByIdempotencyKey: 'byIdempotencyKey',
  ordersByCreatedAt: 'byCreatedAt',
  dishesByOrder: 'byOrder',
  dishesByStatus: 'byStatus',
  purchasesByIngredient: 'byIngredient',
});
