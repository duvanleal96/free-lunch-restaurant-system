import { PutCommand, QueryCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { PurchaseSnapshot } from '../../domain/purchase.entity.js';
import type { PurchaseRepository } from '../../domain/ports/purchase-repository.port.js';
import { toSnapshot } from './purchase-item.js';

export const PURCHASES_BY_INGREDIENT_INDEX = 'byIngredient';

export class DynamoPurchaseRepository implements PurchaseRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  public async record(purchase: PurchaseSnapshot): Promise<void> {
    await this.doc.send(
      new PutCommand({
        TableName: this.tableName,
        Item: purchase,
        // Reintento del mismo evento: no se duplica la fila del historial.
        ConditionExpression: 'attribute_not_exists(purchaseId)',
      }),
    );
  }

  public async listRecentByIngredient(
    ingredient: string,
    limit: number,
  ): Promise<readonly PurchaseSnapshot[]> {
    const result = await this.doc.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: PURCHASES_BY_INGREDIENT_INDEX,
        KeyConditionExpression: 'ingredient = :ingredient',
        ExpressionAttributeValues: { ':ingredient': ingredient },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
    return (result.Items ?? []).flatMap((item) => {
      const snapshot = toSnapshot(item);
      return snapshot ? [snapshot] : [];
    });
  }
}

/** Adaptador de test del puerto `PurchaseRepository`. */
export class InMemoryPurchaseRepository implements PurchaseRepository {
  public readonly records: PurchaseSnapshot[] = [];

  public async record(purchase: PurchaseSnapshot): Promise<void> {
    if (this.records.some((item) => item.purchaseId === purchase.purchaseId)) return;
    this.records.push(purchase);
  }

  public async listRecentByIngredient(
    ingredient: string,
    limit: number,
  ): Promise<readonly PurchaseSnapshot[]> {
    return this.records
      .filter((item) => item.ingredient === ingredient)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
}
