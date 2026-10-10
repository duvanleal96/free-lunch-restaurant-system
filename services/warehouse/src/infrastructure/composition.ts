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
import { CompensateDishUseCase } from '../application/compensate-dish.use-case.js';
import { ReserveIngredientsUseCase } from '../application/reserve-ingredients.use-case.js';
import { RestockIngredientUseCase } from '../application/restock-ingredient.use-case.js';
import { SeedInventoryUseCase } from '../application/seed-inventory.use-case.js';
import { loadWarehouseEnv } from '../config/env.js';
import { DynamoInventoryRepository } from './persistence/dynamo-inventory.repository.js';

const build = () => {
  const env = loadWarehouseEnv();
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
        IngredientsReserved: env.KITCHEN_QUEUE_URL,
        // Al market para comprar; a la cocina solo para que el plato se vea PURCHASING.
        IngredientsShortage: [...env.MARKET_QUEUE_URL, ...env.KITCHEN_QUEUE_URL],
        // Republicación del propio `DishCreated`: reintentar la reserva sin tocar la DLQ.
        DishCreated: env.INBOUND_QUEUE_URL ? [env.INBOUND_QUEUE_URL] : [],
      },
      region: env.AWS_REGION,
      snsEndpoint: env.SNS_ENDPOINT,
      sqsEndpoint: env.SQS_ENDPOINT,
    },
    logger,
  );
  const inventory = new DynamoInventoryRepository(doc, env.INVENTORY_TABLE);

  return {
    env,
    logger,
    bus,
    random: mathRandom,
    idempotency: new DynamoIdempotencyStore(
      doc,
      env.IDEMPOTENCY_TABLE,
      env.SERVICE_NAME,
      systemClock,
    ),
    retryScheduler: new SqsVisibilityRetryScheduler(sqs, env.INBOUND_QUEUE_URL),
    clock: systemClock,
    ids: uuidV7,
    reserveIngredients: new ReserveIngredientsUseCase(
      inventory,
      bus,
      systemClock,
      uuidV7,
      logger,
    ),
    restockIngredient: new RestockIngredientUseCase(inventory, systemClock, logger),
    compensateDish: new CompensateDishUseCase(inventory, systemClock, logger),
    seedInventory: new SeedInventoryUseCase(inventory, systemClock, logger),
  };
};

export type WarehouseContainer = ReturnType<typeof build>;

let container: WarehouseContainer | null = null;

export const getContainer = (): WarehouseContainer => {
  container ??= build();
  return container;
};
