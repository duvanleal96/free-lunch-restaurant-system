import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import type { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Clock } from '../../domain/clock.port.js';
import type {
  IdempotencyClaim,
  IdempotencyStore,
} from '../../domain/idempotency-store.port.js';
import { isConditionalCheckFailed } from './dynamo-client.js';

const TTL_SECONDS = 24 * 60 * 60;

/**
 * Idempotencia sobre DynamoDB (RN-13, nota 6 de la spec).
 *
 * La clave se reclama ANTES del efecto con `attribute_not_exists(pk)`. Es una sola
 * escritura condicional: dos invocaciones concurrentes con el mismo `eventId` no
 * pueden ganar las dos.
 */
export class DynamoIdempotencyStore implements IdempotencyStore {
  public constructor(
    private readonly doc: DynamoDBDocumentClient,
    private readonly tableName: string,
    private readonly service: string,
    private readonly clock: Clock,
    private readonly ttlSeconds: number = TTL_SECONDS,
  ) {}

  public async claim(key: string, value?: string): Promise<IdempotencyClaim> {
    const pk = this.key(key);
    try {
      await this.doc.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            pk,
            value: value ?? null,
            processedAt: this.clock.nowIso(),
            expiresAt: this.clock.epochSeconds() + this.ttlSeconds,
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      );
      return { claimed: true, value };
    } catch (error) {
      if (!isConditionalCheckFailed(error)) throw error;
      const existing = await this.doc.send(
        new GetCommand({ TableName: this.tableName, Key: { pk }, ConsistentRead: true }),
      );
      const stored = existing.Item?.['value'];
      return { claimed: false, value: typeof stored === 'string' ? stored : undefined };
    }
  }

  /** Se invoca cuando el efecto falló: el reintento de SQS debe poder volver a ejecutarlo. */
  public async release(key: string): Promise<void> {
    await this.doc.send(
      new DeleteCommand({ TableName: this.tableName, Key: { pk: this.key(key) } }),
    );
  }

  private key(key: string): string {
    return `${this.service}#${key}`;
  }
}
