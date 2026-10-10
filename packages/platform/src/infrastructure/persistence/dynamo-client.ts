import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

export interface DynamoClientOptions {
  readonly region?: string | undefined;
  /** Endpoint local (LocalStack / DynamoDB Local). En AWS se deja sin definir. */
  readonly endpoint?: string | undefined;
}

/**
 * Cliente DynamoDB compartido por contenedor Lambda. Es el único estado mutable a
 * nivel de módulo permitido por `.claude/rules/backend.md` (singleton de conexión).
 */
export const createDocumentClient = (
  options: DynamoClientOptions = {},
): DynamoDBDocumentClient => {
  const base = new DynamoDBClient({
    ...(options.region ? { region: options.region } : {}),
    ...(options.endpoint ? { endpoint: options.endpoint } : {}),
  });
  return DynamoDBDocumentClient.from(base, {
    marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: false },
  });
};

export const isConditionalCheckFailed = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { name?: string }).name === 'ConditionalCheckFailedException';
