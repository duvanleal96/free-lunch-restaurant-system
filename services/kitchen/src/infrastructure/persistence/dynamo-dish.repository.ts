import {
  BatchWriteCommand,
  GetCommand,
  UpdateCommand,
  type DynamoDBDocumentClient,
} from '@aws-sdk/lib-dynamodb';
import type { DishStatus } from '@restaurant/contracts';
import { isConditionalCheckFailed } from '@restaurant/platform';
import type { DishSnapshot } from '../../domain/dish.entity.js';
import type {
  DishPatch,
  DishRepository,
} from '../../domain/ports/dish-repository.port.js';
import { toSnapshot } from './dish-item.js';

const BATCH_SIZE = 25;
const MAX_UNPROCESSED_RETRIES = 5;

export class DynamoDishRepository implements DishRepository {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  /** `BatchWriteItem` en lotes de 25 — 500 platos son 20 llamadas, no 500. */
  public async createMany(dishes: readonly DishSnapshot[]): Promise<void> {
    for (let i = 0; i < dishes.length; i += BATCH_SIZE) {
      const chunk = dishes.slice(i, i + BATCH_SIZE);
      let requestItems: Record<string, Array<{ PutRequest: { Item: DishSnapshot } }>> = {
        [this.tableName]: chunk.map((Item) => ({ PutRequest: { Item } })),
      };

      for (let attempt = 0; attempt < MAX_UNPROCESSED_RETRIES; attempt += 1) {
        const result = await this.doc.send(new BatchWriteCommand({ RequestItems: requestItems }));
        const pending = result.UnprocessedItems?.[this.tableName];
        if (!pending || pending.length === 0) break;
        // DynamoDB devuelve lo que no pudo escribir por throttling: se reenvía.
        requestItems = {
          [this.tableName]: pending as Array<{ PutRequest: { Item: DishSnapshot } }>,
        };
        if (attempt === MAX_UNPROCESSED_RETRIES - 1) {
          throw new Error(`No se pudieron escribir ${pending.length} platos tras reintentos`);
        }
      }
    }
  }

  public async findById(dishId: string): Promise<DishSnapshot | null> {
    const result = await this.doc.send(
      new GetCommand({ TableName: this.tableName, Key: { dishId }, ConsistentRead: true }),
    );
    return result.Item ? toSnapshot(result.Item) : null;
  }

  /**
   * Transición atómica: `ConditionExpression` sobre el estado actual.
   * Si el plato ya cambió de estado, DynamoDB rechaza la escritura y devolvemos `null`
   * en vez de lanzar: una reentrega de SQS no debe producir un segundo efecto.
   */
  public async transition(
    dishId: string,
    from: readonly DishStatus[],
    to: DishStatus,
    patch: DishPatch,
    now: string,
  ): Promise<DishSnapshot | null> {
    const names: Record<string, string> = { '#status': 'status' };
    const values: Record<string, unknown> = { ':to': to, ':now': now };
    const sets = ['#status = :to', 'updatedAt = :now'];
    const adds: string[] = [];

    from.forEach((status, index) => {
      values[`:from${index}`] = status;
    });
    const guard = from.map((_unused, index) => `#status = :from${index}`).join(' OR ');

    if (patch.deliveredAt !== undefined) {
      sets.push('deliveredAt = :deliveredAt');
      values[':deliveredAt'] = patch.deliveredAt;
    }
    if (patch.failureReason !== undefined) {
      sets.push('failureReason = :failureReason');
      values[':failureReason'] = patch.failureReason;
    }
    if (patch.incrementAttempts) {
      adds.push('attempts :one');
      values[':one'] = 1;
    }

    const expression = `SET ${sets.join(', ')}${adds.length > 0 ? ` ADD ${adds.join(', ')}` : ''}`;

    try {
      const result = await this.doc.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { dishId },
          UpdateExpression: expression,
          ConditionExpression: `attribute_exists(dishId) AND (${guard})`,
          ExpressionAttributeNames: names,
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        }),
      );
      return result.Attributes ? toSnapshot(result.Attributes) : null;
    } catch (error) {
      if (isConditionalCheckFailed(error)) return null;
      throw error;
    }
  }
}
