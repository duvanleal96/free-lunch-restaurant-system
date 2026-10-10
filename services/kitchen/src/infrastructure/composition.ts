import { SQSClient } from '@aws-sdk/client-sqs';
import {
  createDocumentClient,
  createLogger,
  DynamoIdempotencyStore,
  createEventBus,
  mathRandom,
  SqsVisibilityRetryScheduler,
  systemClock,
  uuidV7,
} from '@restaurant/platform';
import { CreateDishesUseCase } from '../application/create-dishes.use-case.js';
import { DeliverDishUseCase } from '../application/deliver-dish.use-case.js';
import { MarkDishPurchasingUseCase } from '../application/mark-dish-purchasing.use-case.js';
import { loadKitchenEnv } from '../config/env.js';
import { DynamoDishRepository } from './persistence/dynamo-dish.repository.js';
import { DeterministicDishIdFactory } from './recipes/deterministic-dish-id.adapter.js';
import { RandomRecipeSelector } from './recipes/random-recipe-selector.adapter.js';

const build = () => {
  const env = loadKitchenEnv();
  const logger = createLogger(env.SERVICE_NAME, env.LOG_LEVEL);

  const doc = createDocumentClient({ region: env.AWS_REGION, endpoint: env.DYNAMO_ENDPOINT });
  const sqs = new SQSClient({
    region: env.AWS_REGION,
    ...(env.SQS_ENDPOINT ? { endpoint: env.SQS_ENDPOINT } : {}),
  });

  const bus = createEventBus(
    {
      topicArn: env.EVENTS_TOPIC_ARN,
      routes: {
        DishCreated: env.WAREHOUSE_QUEUE_URL,
        DishDelivered: env.ORDERS_QUEUE_URL,
        // `DishFailed` va a orders (contador) y a warehouse (compensación de la saga).
        DishFailed: [...env.ORDERS_QUEUE_URL, ...env.WAREHOUSE_QUEUE_URL],
      },
      region: env.AWS_REGION,
      snsEndpoint: env.SNS_ENDPOINT,
      sqsEndpoint: env.SQS_ENDPOINT,
    },
    logger,
  );
  const dishes = new DynamoDishRepository(doc, env.DISHES_TABLE);

  return {
    env,
    logger,
    idempotency: new DynamoIdempotencyStore(
      doc,
      env.IDEMPOTENCY_TABLE,
      env.SERVICE_NAME,
      systemClock,
    ),
    retryScheduler: new SqsVisibilityRetryScheduler(sqs, env.INBOUND_QUEUE_URL),
    createDishes: new CreateDishesUseCase(
      dishes,
      new RandomRecipeSelector(mathRandom),
      new DeterministicDishIdFactory(),
      bus,
      systemClock,
      uuidV7,
      logger,
    ),
    deliverDish: new DeliverDishUseCase(dishes, bus, systemClock, uuidV7, logger),
    markPurchasing: new MarkDishPurchasingUseCase(dishes, systemClock, logger),
  };
};

export type KitchenContainer = ReturnType<typeof build>;

let container: KitchenContainer | null = null;

export const getContainer = (): KitchenContainer => {
  container ??= build();
  return container;
};
