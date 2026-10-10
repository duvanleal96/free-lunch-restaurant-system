import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
  type DynamoDBDocumentClient, DeleteCommand } from '@aws-sdk/lib-dynamodb';
import type { OrderStatus } from '@restaurant/contracts';
import { isConditionalCheckFailed } from '@restaurant/platform';
import { GSI } from '../../config/env.js';
import type { OrderSnapshot } from '../../domain/order.entity.js';
import type {
  DishOutcome,
  OrderPage,
  OrderRepository,
} from '../../domain/ports/order-repository.port.js';
import { decodeCursor, encodeCursor, type DynamoKey } from './cursor.js';
import { toItem, toSnapshot } from './order-item.js';

const ORDER_STATUSES: readonly OrderStatus[] = [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_FAILED',
];

export class DynamoOrderRepository implements OrderRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  public async create(order: OrderSnapshot): Promise<void> {
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: toItem(order),
          ConditionExpression: 'attribute_not_exists(orderId)',
        }),
      );
    } catch (error) {
      // El mismo orderId ya existe: reintento del mismo pedido, no un pedido nuevo.
      if (!isConditionalCheckFailed(error)) throw error;
    }
  }

  public async findById(orderId: string): Promise<OrderSnapshot | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { orderId }, ConsistentRead: true }),
    );
    return result.Item ? toSnapshot(result.Item) : null;
  }

  public async findByIdempotencyKey(idempotencyKey: string): Promise<OrderSnapshot | null> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI.ordersByIdempotencyKey,
        KeyConditionExpression: 'idempotencyKey = :key',
        ExpressionAttributeValues: { ':key': idempotencyKey },
        Limit: 1,
      }),
    );
    const first = result.Items?.[0];
    return first ? toSnapshot(first) : null;
  }

  /**
   * El GSI `byCreatedAt` tiene `status` como clave de partición, así que el historial
   * global se obtiene consultando los cuatro estados en paralelo y mezclando por fecha.
   * Sigue siendo `Query`, nunca `Scan`.
   */
  public async listRecent(limit: number, cursor: string | null): Promise<OrderPage> {
    const startKeys = decodeCursor(cursor);
    const pages = await Promise.all(
      ORDER_STATUSES.map(async (status) => {
        const exclusive = startKeys[status];
        const result = await this.doc.send(
          new QueryCommand({
            TableName: this.tableName,
            IndexName: GSI.ordersByCreatedAt,
            KeyConditionExpression: '#status = :status',
            ExpressionAttributeNames: { '#status': 'status' },
            ExpressionAttributeValues: { ':status': status },
            ScanIndexForward: false,
            Limit: limit,
            ...(exclusive ? { ExclusiveStartKey: exclusive as Record<string, never> } : {}),
          }),
        );
        return {
          status,
          items: (result.Items ?? []).flatMap((item) => {
            const snapshot = toSnapshot(item);
            return snapshot ? [snapshot] : [];
          }),
          lastKey: result.LastEvaluatedKey as DynamoKey | undefined,
        };
      }),
    );

    const merged = pages
      .flatMap((page) => page.items)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);

    const nextKeys: Record<string, DynamoKey | undefined> = {};
    for (const page of pages) nextKeys[page.status] = page.lastKey;

    return { items: merged, nextCursor: encodeCursor(nextKeys) };
  }

  public async listByStatus(
    status: OrderStatus,
    limit: number,
  ): Promise<readonly OrderSnapshot[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI.ordersByCreatedAt,
        KeyConditionExpression: '#status = :status',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (result.Items ?? []).flatMap((item) => {
      const snapshot = toSnapshot(item);
      return snapshot ? [snapshot] : [];
    });
  }

  /** `ADD` atómico: es la operación que hace correcto el contador bajo concurrencia. */
  public async incrementOutcome(
    orderId: string,
    outcome: DishOutcome,
    now: string,
  ): Promise<OrderSnapshot | null> {
    const counter = outcome === 'delivered' ? 'deliveredCount' : 'failedCount';
    try {
      const result = await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { orderId },
          UpdateExpression: `ADD #counter :one SET updatedAt = :now`,
          ConditionExpression: 'attribute_exists(orderId)',
          ExpressionAttributeNames: { '#counter': counter },
          ExpressionAttributeValues: { ':one': 1, ':now': now },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return result.Attributes ? toSnapshot(result.Attributes) : null;
    } catch (error) {
      if (isConditionalCheckFailed(error)) return null;
      throw error;
    }
  }

  public async updateStatus(orderId: string, status: OrderStatus, now: string): Promise<void> {
    await this.doc.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: { orderId },
        UpdateExpression: 'SET #status = :status, updatedAt = :now',
        ConditionExpression: 'attribute_exists(orderId)',
        ExpressionAttributeNames: { '#status': 'status' },
        ExpressionAttributeValues: { ':status': status, ':now': now },
      }),
    );
  }

  /**
   * Solo para `POST /admin/reset`.
   *
   * Sin `Scan`: ni siquiera sobre la tabla propia. Se recorren los cuatro estados por
   * el GSI `byCreatedAt` y se borra en lotes de 25. La política de IAM del servicio no
   * concede `dynamodb:Scan` a nadie, y esto funciona exactamente con lo que sí concede.
   */
  /** Compensación de la saga de creación. `DeleteItem` ya es idempotente. */
  public async delete(orderId: string): Promise<void> {
    await this.doc.send(new DeleteCommand({ TableName: this.tableName, Key: { orderId } }));
  }

  public async deleteAll(limit: number): Promise<number> {
    const pages = await Promise.all(
      ORDER_STATUSES.map((status) => this.listByStatus(status, limit)),
    );
    const keys = pages.flat().slice(0, limit).map((order) => ({ orderId: order.orderId }));

    let deleted = 0;
    for (let i = 0; i < keys.length; i += 25) {
      const chunk = keys.slice(i, i + 25);
      if (chunk.length === 0) continue;
      await this.doc.send(
        new BatchWriteCommand({
          RequestItems: { [this.tableName]: chunk.map((Key) => ({ DeleteRequest: { Key } })) },
        }),
      );
      deleted += chunk.length;
    }
    return deleted;
  }
}
