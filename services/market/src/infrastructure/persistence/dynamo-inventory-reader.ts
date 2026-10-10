import { GetCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Ingredient } from '@restaurant/contracts';
import type { InventoryReader } from '../../domain/ports/inventory-reader.port.js';

/**
 * Lectura consistente del stock para el single-flight (CRITERIO-2.7).
 *
 * `ConsistentRead: true` no es un lujo aquí: con lectura eventual el consumer podría
 * ver el stock de antes de la compra anterior y comprar de más.
 */
export class DynamoInventoryReader implements InventoryReader {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  public async quantityOf(ingredient: Ingredient): Promise<number> {
    const result = await this.doc.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { ingredient },
        ProjectionExpression: 'quantity',
        ConsistentRead: true,
      }),
    );
    const quantity = Number(result.Item?.['quantity'] ?? 0);
    return Number.isFinite(quantity) ? quantity : 0;
  }
}

/** Adaptador de test del puerto `InventoryReader`. */
export class InMemoryInventoryReader implements InventoryReader {
  public constructor(private readonly stock: Map<string, number> = new Map()) {}

  public async quantityOf(ingredient: Ingredient): Promise<number> {
    return this.stock.get(ingredient) ?? 0;
  }

  public set(ingredient: Ingredient, quantity: number): void {
    this.stock.set(ingredient, quantity);
  }
}
