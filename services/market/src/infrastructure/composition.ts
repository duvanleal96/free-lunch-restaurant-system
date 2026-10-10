import { SQSClient } from '@aws-sdk/client-sqs';
import {
  CircuitBreaker,
  createDocumentClient,
  createEventBus,
  createLogger,
  DynamoIdempotencyStore,
  mathRandom,
  SqsVisibilityRetryScheduler,
  systemClock,
  uuidV7,
} from '@restaurant/platform';
import { PurchaseShortfallUseCase } from '../application/purchase-shortfall.use-case.js';
import { loadMarketEnv } from '../config/env.js';
import { AlegraMarketGateway } from './market/alegra-market.gateway.js';
import { DynamoInventoryReader } from './persistence/dynamo-inventory-reader.js';
import { DynamoPurchaseRepository } from './persistence/dynamo-purchase.repository.js';

const build = () => {
  const env = loadMarketEnv();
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
        IngredientsPurchased: env.WAREHOUSE_QUEUE_URL,
        PurchaseFailed: env.WAREHOUSE_QUEUE_URL,
        // Republicación del propio faltante: evita la DLQ cuando la plaza no tiene stock.
        IngredientsShortage: env.INBOUND_QUEUE_URL ? [env.INBOUND_QUEUE_URL] : [],
      },
      region: env.AWS_REGION,
      snsEndpoint: env.SNS_ENDPOINT,
      sqsEndpoint: env.SQS_ENDPOINT,
    },
    logger,
  );

  // El breaker vive a nivel de módulo: su estado sobrevive entre invocaciones calientes
  // del mismo contenedor, que es lo que lo hace útil (CRITERIO-2.4).
  const breaker = new CircuitBreaker({
    failureThreshold: env.CIRCUIT_FAILURE_THRESHOLD,
    openMs: env.MARKET_CIRCUIT_BREAKER_MS,
    clock: systemClock,
  });

  const gateway = new AlegraMarketGateway(
    {
      baseUrl: env.MARKET_API_BASE_URL,
      timeoutMs: env.MARKET_TIMEOUT_MS,
      maxAttempts: env.MARKET_MAX_RETRIES,
    },
    breaker,
    mathRandom,
    systemClock,
    logger,
  );

  return {
    env,
    logger,
    bus,
    breaker,
    random: mathRandom,
    ids: uuidV7,
    idempotency: new DynamoIdempotencyStore(
      doc,
      env.IDEMPOTENCY_TABLE,
      env.SERVICE_NAME,
      systemClock,
    ),
    retryScheduler: new SqsVisibilityRetryScheduler(sqs, env.INBOUND_QUEUE_URL),
    purchaseShortfall: new PurchaseShortfallUseCase(
      gateway,
      new DynamoPurchaseRepository(doc, env.PURCHASES_TABLE),
      new DynamoInventoryReader(doc, env.INVENTORY_TABLE),
      bus,
      systemClock,
      uuidV7,
      logger,
    ),
  };
};

export type MarketContainer = ReturnType<typeof build>;

let container: MarketContainer | null = null;

export const getContainer = (): MarketContainer => {
  container ??= build();
  return container;
};
