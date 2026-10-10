/**
 * Custom Resource de CloudFormation: semilla IDEMPOTENTE del inventario (RN-01).
 *
 * Escribe 5 unidades de cada uno de los 10 ingredientes con
 * `ConditionExpression: attribute_not_exists(ingredient)`.
 *
 * Consecuencia buscada (docs/DEPLOYMENT.md §7): un `cdk deploy` repetido NO reinicia
 * el inventario. Para volver al estado inicial existe `POST /api/v1/admin/reset`.
 *
 * Runtime: Node.js 22. El AWS SDK v3 viene incluido en el runtime gestionado,
 * por eso este archivo no necesita bundling ni dependencias.
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
];

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));

async function seed(tableName, initialStock) {
  const now = new Date().toISOString();
  let created = 0;
  let preserved = 0;

  for (const ingredient of INGREDIENTS) {
    try {
      await doc.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            ingredient,
            quantity: initialStock,
            totalConsumed: 0,
            totalPurchased: 0,
            updatedAt: now,
          },
          // Idempotencia: si el ítem ya existe se respeta su cantidad actual.
          ConditionExpression: 'attribute_not_exists(ingredient)',
        }),
      );
      created += 1;
    } catch (error) {
      if (error?.name === 'ConditionalCheckFailedException') {
        preserved += 1;
        continue;
      }
      throw error;
    }
  }

  return { created, preserved };
}

async function respond(event, status, data, reason) {
  const body = JSON.stringify({
    Status: status,
    Reason: reason ?? 'Ver CloudWatch Logs',
    PhysicalResourceId: `inventory-seed-${event.ResourceProperties?.TableName ?? 'unknown'}`,
    StackId: event.StackId,
    RequestId: event.RequestId,
    LogicalResourceId: event.LogicalResourceId,
    NoEcho: false,
    Data: data ?? {},
  });

  const response = await fetch(event.ResponseURL, {
    method: 'PUT',
    headers: { 'content-type': '', 'content-length': String(Buffer.byteLength(body)) },
    body,
  });

  if (!response.ok) {
    throw new Error(`cfn-response fallo: ${response.status}`);
  }
}

export const handler = async (event) => {
  console.log(JSON.stringify({ msg: 'seed-inventory.start', requestType: event.RequestType }));

  try {
    if (event.RequestType === 'Delete') {
      // Borrar la tabla es responsabilidad de CloudFormation; la semilla no borra datos.
      await respond(event, 'SUCCESS', { seeded: 'skipped' });
      return;
    }

    const tableName = event.ResourceProperties.TableName;
    const initialStock = Number(event.ResourceProperties.InitialStock);

    if (!tableName || !Number.isInteger(initialStock) || initialStock < 0) {
      throw new Error('TableName e InitialStock (entero >= 0) son obligatorios');
    }

    const result = await seed(tableName, initialStock);
    console.log(JSON.stringify({ msg: 'seed-inventory.done', ...result }));

    await respond(event, 'SUCCESS', {
      created: String(result.created),
      preserved: String(result.preserved),
    });
  } catch (error) {
    console.error(JSON.stringify({ msg: 'seed-inventory.error', error: String(error) }));
    await respond(event, 'FAILED', {}, String(error?.message ?? error));
  }
};
