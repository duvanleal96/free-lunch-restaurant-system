import { SQSClient } from '@aws-sdk/client-sqs';
import {
  createDocumentClient,
  createEventBus,
  createLogger,
  DynamoIdempotencyStore,
  SqsVisibilityRetryScheduler,
  systemClock,
  uuidV7,
} from '@restaurant/platform';
import { loadOrdersEnv } from '../config/env.js';
import { CreateOrderUseCase } from '../application/create-order.use-case.js';
import { GetDashboardUseCase } from '../application/get-dashboard.use-case.js';
import { GetOrderUseCase } from '../application/get-order.use-case.js';
import { ListOrdersUseCase } from '../application/list-orders.use-case.js';
import { RecordDishOutcomeUseCase } from '../application/record-dish-outcome.use-case.js';
import { ResetDemoUseCase } from '../application/reset-demo.use-case.js';
import { DynamoOrderRepository } from './persistence/dynamo-order.repository.js';
import {
  DynamoDemoResetGateway,
  DynamoDishReadRepository,
  DynamoInventoryReadRepository,
  DynamoPurchaseReadRepository,
} from './persistence/dynamo-read-models.js';

/**
 * Composition root del servicio `orders`.
 *
 * Se construye UNA vez por contenedor Lambda, fuera del handler, para que las
 * invocaciones en caliente reutilicen clientes y conexiones (`.claude/rules/backend.md`).
 */
const build = () => {
  const env = loadOrdersEnv();
  const logger = createLogger(env.SERVICE_NAME, env.LOG_LEVEL);

  const doc = createDocumentClient({
    region: env.AWS_REGION,
    endpoint: env.DYNAMO_ENDPOINT,
  });
  const sqs = new SQSClient({
    region: env.AWS_REGION,
    ...(env.SQS_ENDPOINT ? { endpoint: env.SQS_ENDPOINT } : {}),
  });

  const bus = createEventBus(
    {
      topicArn: env.EVENTS_TOPIC_ARN,
      routes: { OrderPlaced: env.KITCHEN_QUEUE_URL },
      region: env.AWS_REGION,
      snsEndpoint: env.SNS_ENDPOINT,
      sqsEndpoint: env.SQS_ENDPOINT,
    },
    logger,
  );
  const idempotency = new DynamoIdempotencyStore(
    doc,
    env.IDEMPOTENCY_TABLE,
    env.SERVICE_NAME,
    systemClock,
  );
  const retryScheduler = new SqsVisibilityRetryScheduler(sqs, env.INBOUND_QUEUE_URL);

  const orders = new DynamoOrderRepository(doc, env.ORDERS_TABLE);
  const dishes = new DynamoDishReadRepository(doc, env.DISHES_TABLE, logger);
  const inventory = new DynamoInventoryReadRepository(doc, env.INVENTORY_TABLE);
  const purchases = new DynamoPurchaseReadRepository(doc, env.PURCHASES_TABLE);
  const resetGateway = new DynamoDemoResetGateway(doc, env.INVENTORY_TABLE);

  return {
    env,
    logger,
    idempotency,
    retryScheduler,
    inventory,
    purchases,
    createOrder: new CreateOrderUseCase(orders, idempotency, bus, systemClock, uuidV7, logger),
    getOrder: new GetOrderUseCase(orders, dishes),
    listOrders: new ListOrdersUseCase(orders),
    getDashboard: new GetDashboardUseCase(
      orders,
      dishes,
      inventory,
      purchases,
      systemClock,
    ),
    recordDishOutcome: new RecordDishOutcomeUseCase(orders, systemClock, logger),
    resetDemo: new ResetDemoUseCase(orders, resetGateway, systemClock, logger),
  };
};

export type OrdersContainer = ReturnType<typeof build>;

let container: OrdersContainer | null = null;

export const getContainer = (): OrdersContainer => {
  container ??= build();
  return container;
};
