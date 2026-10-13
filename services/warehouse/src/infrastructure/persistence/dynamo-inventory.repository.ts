import {
  TransactionCanceledException,
  type CancellationReason,
  type ReturnValuesOnConditionCheckFailure,
} from '@aws-sdk/client-dynamodb';
import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  TransactWriteCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import {
  INGREDIENTS,
  type Ingredient,
  type MissingIngredient,
  type RecipeIngredient,
} from '@restaurant/contracts';
import { isConditionalCheckFailed, retry, type RandomSource } from '@restaurant/platform';
import {
  InsufficientStockError,
  InventoryContentionError,
  ReservationAlreadyExistsError,
} from '../../domain/errors.js';
import {
  aggregateIngredients,
  reservationKey,
  type InventorySnapshot,
  type Reservation,
} from '../../domain/inventory.js';
import type { InventoryRepository } from '../../domain/ports/inventory-repository.port.js';
import { toReservation, toSnapshot } from './inventory-item.js';

const CONDITIONAL_CHECK_FAILED = 'ConditionalCheckFailed';
/** `ALL_OLD` devuelve el ítem tal como estaba cuando la condición falla: de ahí sale `missing[]`. */
const ALL_OLD: ReturnValuesOnConditionCheckFailure = 'ALL_OLD';

/**
 * Códigos de cancelación/throttling que son CONTENCIÓN, no resultado de negocio.
 *
 * `TransactionConflict` es el que importa: bajo ráfaga, DynamoDB cancela así cuando dos
 * transacciones tocan la misma fila a la vez. No dice nada sobre el stock.
 */
const TRANSACTION_CONFLICT = 'TransactionConflict';
const THROTTLING_NAMES = new Set([
  'ThrottlingException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
  'InternalServerError',
  'ServiceUnavailable',
]);

/**
 * Excepciones de contención que DynamoDB lanza como error de PRIMER NIVEL, no dentro de
 * `CancellationReasons`.
 *
 * `TransactionConflictException` ("Transaction is ongoing for the item") aparece cuando
 * otra transacción está tocando el mismo ítem. Una primera versión de este código solo
 * inspeccionaba `CancellationReasons`, así que esta excepción se escapaba, el handler
 * fallaba y el plato acababa en la DLQ tras 3 entregas. Ocurrió en AWS con 15 platos
 * compitiendo por las mismas filas de inventario.
 */
const CONTENTION_EXCEPTION_NAMES = new Set([
  'TransactionConflictException',
  'TransactionInProgressException',
]);

/** El SDK no siempre rellena `name`; el mensaje es la segunda red. */
const CONTENTION_MESSAGE_HINTS = ['transaction is ongoing', 'transaction conflict'];

const hasTransactionConflict = (error: unknown): boolean => {
  if (
    error instanceof TransactionCanceledException &&
    (error.CancellationReasons ?? []).some((reason) => reason?.Code === TRANSACTION_CONFLICT)
  ) {
    return true;
  }
  const name = (error as { name?: string } | null)?.name ?? '';
  if (CONTENTION_EXCEPTION_NAMES.has(name)) return true;
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  return CONTENTION_MESSAGE_HINTS.some((hint) => message.includes(hint));
};

const isThrottling = (error: unknown): boolean =>
  THROTTLING_NAMES.has((error as { name?: string } | null)?.name ?? '');

/** Reintentable = contención o throttling. Nunca un error de negocio. */
const isContention = (error: unknown): boolean =>
  hasTransactionConflict(error) || isThrottling(error);

/** Reintentos cortos y densos: la contención se resuelve en milisegundos, no en segundos. */
const CONTENTION_ATTEMPTS = 6;
const CONTENTION_BACKOFF = {
  baseDelayMs: 15,
  maxDelayMs: 400,
  multiplier: 2,
  jitterRatio: 1,
} as const;

export class DynamoInventoryRepository implements InventoryRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
    /** Inyectable para que el jitter del backoff sea determinista en los tests. */
    private readonly random: RandomSource = { next: () => Math.random() },
  ) {}

  /**
   * Reintenta una operación mientras el fallo sea CONTENCIÓN, nunca si es de negocio.
   *
   * `InsufficientStockError` y `ReservationAlreadyExistsError` salen al primer intento:
   * son respuestas, no fallos. Solo `TransactionConflict` y el throttling se reintentan,
   * con backoff corto porque la contención se resuelve en milisegundos.
   *
   * Si se agotan los intentos lanza `InventoryContentionError`, que el consumer trata
   * como transitorio y devuelve a la cola sin quemar un `maxReceiveCount`.
   */
  private async withContentionRetry<T>(operation: string, run: () => Promise<T>): Promise<T> {
    try {
      return await retry(run, {
        attempts: CONTENTION_ATTEMPTS,
        policy: CONTENTION_BACKOFF,
        random: this.random,
        isRetryable: isContention,
      });
    } catch (error) {
      if (isContention(error)) throw new InventoryContentionError(operation, CONTENTION_ATTEMPTS);
      throw error;
    }
  }

  /**
   * RN-12 / CRITERIO-2.6 — reserva todo-o-nada.
   *
   * Una sola `TransactWriteItems` con N+1 operaciones:
   *   · N `Update` con `ConditionExpression: quantity >= :needed` (RN-06), y
   *   · 1 `Put` del registro de reserva con `attribute_not_exists`, que a la vez
   *     deja constancia de qué devolver si la saga compensa (ADR-0005) y hace que
   *     reprocesar el mismo plato no descuente dos veces.
   *
   * `ReturnValuesOnConditionCheckFailure: ALL_OLD` es lo que permite leer, desde
   * `CancellationReasons`, cuánto stock había realmente y construir `missing[]` sin
   * una segunda lectura (que además sería una race condition).
   */
  public async reserve(reservation: Reservation): Promise<void> {
    const items = aggregateIngredients(reservation.items);
    const reservationIndex = items.length;

    await this.withContentionRetry('reserve', async () => {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            ...items.map((item) => ({
              Update: {
                TableName: this.tableName,
                Key: { ingredient: item.ingredient },
                UpdateExpression:
                  'SET quantity = quantity - :needed, ' +
                  'totalConsumed = if_not_exists(totalConsumed, :zero) + :needed, ' +
                  'updatedAt = :now',
                ConditionExpression: 'attribute_exists(ingredient) AND quantity >= :needed',
                ExpressionAttributeValues: {
                  ':needed': item.quantity,
                  ':zero': 0,
                  ':now': reservation.reservedAt,
                },
                ReturnValuesOnConditionCheckFailure: ALL_OLD,
              },
            })),
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  ingredient: reservationKey(reservation.dishId),
                  dishId: reservation.dishId,
                  orderId: reservation.orderId,
                  items,
                  reservedAt: reservation.reservedAt,
                },
                ConditionExpression: 'attribute_not_exists(ingredient)',
              },
            },
          ],
        }),
      );
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error;

      // Contención: no dice NADA sobre el stock. Relanzar para que el wrapper reintente.
      if (hasTransactionConflict(error)) throw error;

      const reasons = error.CancellationReasons ?? [];

      if (reasons[reservationIndex]?.Code === CONDITIONAL_CHECK_FAILED) {
        throw new ReservationAlreadyExistsError(reservation.dishId);
      }

      const missing = this.deriveMissing(items, reasons);
      if (missing.length === 0) throw error;
      throw new InsufficientStockError(reservation.dishId, missing);
    }
    });
  }

  /** Traduce `CancellationReasons` a la lista exacta de faltantes (nota 2 de la spec). */
  private deriveMissing(
    items: readonly RecipeIngredient[],
    reasons: readonly CancellationReason[],
  ): MissingIngredient[] {
    return items.flatMap((item, index) => {
      const reason = reasons[index];
      if (reason?.Code !== CONDITIONAL_CHECK_FAILED) return [];
      const available = reason.Item
        ? Number((unmarshall(reason.Item) as { quantity?: unknown }).quantity ?? 0)
        : 0;
      const shortfall = item.quantity - (Number.isFinite(available) ? available : 0);
      return shortfall > 0
        ? [{ ingredient: item.ingredient, quantity: shortfall, required: item.quantity }]
        : [];
    });
  }

  /**
   * Reposición tras una compra YA PAGADA a la plaza. Si este mensaje muere, se pierde
   * el dinero y el stock nunca se repone: por eso reintenta ante throttling.
   */
  public async restock(ingredient: Ingredient, quantity: number, now: string): Promise<void> {
    await this.withContentionRetry('restock', async () => {
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { ingredient },
        UpdateExpression:
          'SET updatedAt = :now ADD quantity :bought, totalPurchased :bought',
        ExpressionAttributeValues: { ':bought': quantity, ':now': now },
      }),
    );
    });
  }

  public async compensate(dishId: string, now: string): Promise<readonly RecipeIngredient[]> {
    const reservation = await this.findReservation(dishId);
    if (!reservation) return [];

    return this.withContentionRetry('compensate', async () => {
    try {
      await this.doc.send(
        new TransactWriteCommand({
          TransactItems: [
            ...reservation.items.map((item) => ({
              Update: {
                TableName: this.tableName,
                Key: { ingredient: item.ingredient },
                UpdateExpression: 'SET updatedAt = :now ADD quantity :back',
                ExpressionAttributeValues: { ':back': item.quantity, ':now': now },
              },
            })),
            {
              Delete: {
                TableName: this.tableName,
                Key: { ingredient: reservationKey(dishId) },
                ConditionExpression: 'attribute_exists(ingredient)',
              },
            },
          ],
        }),
      );
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error;

      // Contención: relanzar para que el wrapper reintente.
      if (hasTransactionConflict(error)) throw error;

      // Solo el `Delete` con la condición fallida significa "otro consumer ya compensó".
      // Antes se tragaba CUALQUIER cancelación y se devolvía [] como si todo hubiera ido
      // bien: eso fugaba inventario en silencio, porque los ingredientes nunca volvían
      // y nadie se enteraba. Cualquier otra cancelación se propaga.
      const reasons = error.CancellationReasons ?? [];
      const deleteIndex = reservation.items.length;
      if (reasons[deleteIndex]?.Code === CONDITIONAL_CHECK_FAILED) return [];

      throw error;
    }
    return reservation.items;
    });
  }

  public async findReservation(dishId: string): Promise<Reservation | null> {
    const result = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { ingredient: reservationKey(dishId) },
        ConsistentRead: true,
      }),
    );
    return result.Item ? toReservation(result.Item) : null;
  }

  /** Los 10 ingredientes son una lista cerrada: `BatchGetItem` por clave, cero `Scan`. */
  public async list(): Promise<readonly InventorySnapshot[]> {
    const result = await this.doc.send(
      new BatchGetCommand({
        RequestItems: {
          [this.tableName]: { Keys: INGREDIENTS.map((ingredient) => ({ ingredient })) },
        },
      }),
    );
    return (result.Responses?.[this.tableName] ?? []).flatMap((item) => {
      const snapshot = toSnapshot(item);
      return snapshot ? [snapshot] : [];
    });
  }

  public async seed(quantityPerIngredient: number, now: string): Promise<number> {
    const results = await Promise.all(
      INGREDIENTS.map(async (ingredient) => {
        try {
          await this.doc.send(
            new PutCommand({
              TableName: this.tableName,
              Item: {
                ingredient,
                quantity: quantityPerIngredient,
                totalConsumed: 0,
                totalPurchased: 0,
                updatedAt: now,
              },
              ConditionExpression: 'attribute_not_exists(ingredient)',
            }),
          );
          return 1;
        } catch (error) {
          if (isConditionalCheckFailed(error)) return 0;
          throw error;
        }
      }),
    );
    return results.reduce<number>((sum, created) => sum + created, 0);
  }

  /** Utilidad de mantenimiento: borra un registro de reserva huérfano. */
  public async dropReservation(dishId: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({
        TableName: this.tableName,
        Key: { ingredient: reservationKey(dishId) },
      }),
    );
  }
}
