import type { SQSEvent, SQSRecord } from 'aws-lambda';
import type { DishCreated, EventEnvelope, RecipeIngredient } from '@restaurant/contracts';
import type { Logger } from '@restaurant/platform';
import { FixedClock, InMemoryEventBus, SequentialIdGenerator } from '@restaurant/platform/testing';
import { ReserveIngredientsUseCase } from '../src/application/reserve-ingredients.use-case.js';
import type { InventoryRepository } from '../src/domain/ports/inventory-repository.port.js';
import type { InventorySnapshot, Reservation } from '../src/domain/inventory.js';
import { InMemoryInventoryRepository } from '../src/infrastructure/persistence/in-memory-inventory.repository.js';

export const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silentLogger,
};

export const dishCreated = (
  dishId: string,
  ingredients: readonly RecipeIngredient[],
  orderId = 'order-1',
): DishCreated => ({ dishId, orderId, recipeId: 'test-recipe', ingredients: [...ingredients] });

/** Cede el control `ticks` veces: fuerza a que las reservas concurrentes se entrelacen. */
export const yieldTicks = async (ticks: number): Promise<void> => {
  for (let i = 0; i < ticks; i += 1) await Promise.resolve();
};

/**
 * Decorador de prueba: entrelaza las llamadas a `reserve` con retardos de microtareas
 * distintos por llamada y registra el stock mínimo observado tras cada reserva.
 *
 * No altera la semántica del repositorio: solo garantiza que las 100 invocaciones NO se
 * ejecuten una detrás de otra en orden de llegada (sería una prueba demasiado amable).
 */
export class InterleavingInventory implements InventoryRepository {
  public readonly observedStock: number[] = [];

  private calls = 0;

  public constructor(
    private readonly inner: InMemoryInventoryRepository,
    private readonly watch: Parameters<InMemoryInventoryRepository['quantityOf']>[0],
  ) {}

  public async reserve(reservation: Reservation): Promise<void> {
    this.calls += 1;
    await yieldTicks((this.calls * 7) % 5);
    try {
      await this.inner.reserve(reservation);
    } finally {
      this.observedStock.push(this.inner.quantityOf(this.watch));
    }
  }

  public restock: InventoryRepository['restock'] = (i, q, n) => this.inner.restock(i, q, n);

  public compensate: InventoryRepository['compensate'] = (d, n) => this.inner.compensate(d, n);

  public findReservation: InventoryRepository['findReservation'] = (d) =>
    this.inner.findReservation(d);

  public list = (): Promise<readonly InventorySnapshot[]> => this.inner.list();

  public seed: InventoryRepository['seed'] = (q, n) => this.inner.seed(q, n);
}

export interface Harness {
  readonly repo: InMemoryInventoryRepository;
  readonly bus: InMemoryEventBus;
  readonly clock: FixedClock;
  readonly ids: SequentialIdGenerator;
  readonly reserve: ReserveIngredientsUseCase;
}

export const harness = (
  initial: ConstructorParameters<typeof InMemoryInventoryRepository>[0],
  wrap?: (repo: InMemoryInventoryRepository) => InventoryRepository,
): Harness => {
  const repo = new InMemoryInventoryRepository(initial);
  const inventory = wrap ? wrap(repo) : repo;
  const bus = new InMemoryEventBus();
  const clock = new FixedClock('2026-01-01T00:00:00.000Z');
  const ids = new SequentialIdGenerator();
  return {
    repo,
    bus,
    clock,
    ids,
    reserve: new ReserveIngredientsUseCase(inventory, bus, clock, ids, silentLogger),
  };
};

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
