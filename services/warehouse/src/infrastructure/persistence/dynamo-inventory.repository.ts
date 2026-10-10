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
import { isConditionalCheckFailed } from '@restaurant/platform';
import { InsufficientStockError, ReservationAlreadyExistsError } from '../../domain/errors.js';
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

export class DynamoInventoryRepository implements InventoryRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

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
      const reasons = error.CancellationReasons ?? [];

      if (reasons[reservationIndex]?.Code === CONDITIONAL_CHECK_FAILED) {
        throw new ReservationAlreadyExistsError(reservation.dishId);
      }

      const missing = this.deriveMissing(items, reasons);
      if (missing.length === 0) throw error;
      throw new InsufficientStockError(reservation.dishId, missing);
    }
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

  public async restock(ingredient: Ingredient, quantity: number, now: string): Promise<void> {
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { ingredient },
        UpdateExpression:
          'SET updatedAt = :now ADD quantity :bought, totalPurchased :bought',
        ExpressionAttributeValues: { ':bought': quantity, ':now': now },
      }),
    );
  }

  public async compensate(dishId: string, now: string): Promise<readonly RecipeIngredient[]> {
    const reservation = await this.findReservation(dishId);
    if (!reservation) return [];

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
      // Otro consumer compensó primero: la reserva ya no existe y no hay nada que hacer.
      if (error instanceof TransactionCanceledException) return [];
      throw error;
    }
    return reservation.items;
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
