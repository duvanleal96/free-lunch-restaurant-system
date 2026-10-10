import type { SQSEvent, SQSRecord } from 'aws-lambda';
import type { EventEnvelope, Ingredient } from '@restaurant/contracts';
import type { Logger } from '@restaurant/platform';
import { FixedClock, InMemoryEventBus, SequentialIdGenerator } from '@restaurant/platform/testing';
import { PurchaseShortfallUseCase } from '../src/application/purchase-shortfall.use-case.js';
import type { InventoryReader } from '../src/domain/ports/inventory-reader.port.js';
import type { MarketGateway } from '../src/domain/ports/market-gateway.port.js';
import type { PurchaseRepository } from '../src/domain/ports/purchase-repository.port.js';
import type { PurchaseSnapshot } from '../src/domain/purchase.entity.js';
import {
  FakeMarketGateway,
  type FakeMarketScript,
} from '../src/infrastructure/market/fake-market.gateway.js';

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

/** Historial de compras en memoria (RN-09). */
export class InMemoryPurchaseRepository implements PurchaseRepository {
  public readonly records: PurchaseSnapshot[] = [];

  public async record(purchase: PurchaseSnapshot): Promise<void> {
    this.records.push(purchase);
  }

  public async listRecentByIngredient(
    ingredient: string,
    limit: number,
  ): Promise<readonly PurchaseSnapshot[]> {
    return this.records.filter((p) => p.ingredient === ingredient).slice(0, limit);
  }
}

/**
 * Lector de stock que simula a la bodega: lo comprado (`IngredientsPurchased`) se suma
 * al stock y `consume` simula a los platos que reservan lo repuesto.
 */
export class LedgerInventoryReader implements InventoryReader {
  private readonly stock = new Map<string, number>();

  private applied = 0;

  public constructor(initial: Partial<Record<Ingredient, number>> = {}) {
    for (const [ingredient, quantity] of Object.entries(initial)) {
      this.stock.set(ingredient, quantity);
    }
  }

  public async quantityOf(ingredient: Ingredient): Promise<number> {
    return this.stock.get(ingredient) ?? 0;
  }

  public consume(ingredient: Ingredient, quantity: number): void {
    this.stock.set(ingredient, (this.stock.get(ingredient) ?? 0) - quantity);
  }

  /** Aplica al stock las compras publicadas desde la última sincronización. */
  public syncFrom(bus: InMemoryEventBus): void {
    const purchases = bus.ofType('IngredientsPurchased');
    for (const message of purchases.slice(this.applied)) {
      const payload = message.envelope.payload as { ingredient: string; quantity: number };
      this.stock.set(payload.ingredient, (this.stock.get(payload.ingredient) ?? 0) + payload.quantity);
    }
    this.applied = purchases.length;
  }
}

export interface MarketHarness {
  readonly useCase: PurchaseShortfallUseCase;
  readonly purchases: InMemoryPurchaseRepository;
  readonly reader: LedgerInventoryReader;
  readonly bus: InMemoryEventBus;
  readonly clock: FixedClock;
  readonly ids: SequentialIdGenerator;
}

export const marketHarness = (options: {
  readonly gateway: MarketGateway;
  readonly stock?: Partial<Record<Ingredient, number>>;
  readonly reader?: InventoryReader;
}): MarketHarness => {
  const purchases = new InMemoryPurchaseRepository();
  const reader = new LedgerInventoryReader(options.stock);
  const bus = new InMemoryEventBus();
  const clock = new FixedClock('2026-01-01T00:00:00.000Z');
  const ids = new SequentialIdGenerator('22222222');
  return {
    useCase: new PurchaseShortfallUseCase(
      options.gateway,
      purchases,
      options.reader ?? reader,
      bus,
      clock,
      ids,
      silentLogger,
    ),
    purchases,
    reader,
    bus,
    clock,
    ids,
  };
};

export const fakeMarket = (script?: readonly FakeMarketScript[]): FakeMarketGateway =>
  new FakeMarketGateway(script);

export const shortageInput = (
  overrides: Partial<{
    dishId: string;
    ingredient: Ingredient;
    needed: number;
    attempt: number;
  }> = {},
) => ({
  dishId: 'dish-1',
  orderId: 'order-1',
  ingredient: 'tomato' as Ingredient,
  needed: 1,
  attempt: 1,
  causationId: 'shortage-event',
  ...overrides,
});

export const buildRecord = (
  envelope: EventEnvelope<unknown>,
  options: { messageId: string; receiveCount?: number },
): SQSRecord =>
  ({
    messageId: options.messageId,
    receiptHandle: `receipt-${options.messageId}`,
    body: JSON.stringify(envelope),
    attributes: { ApproximateReceiveCount: String(options.receiveCount ?? 1) },
    messageAttributes: {},
  }) as unknown as SQSRecord;

export const sqsEvent = (...records: SQSRecord[]): SQSEvent => ({ Records: records });
