#!/usr/bin/env node
/**
 * Semilla del inventario para ejecución manual (RN-01).
 *
 * En AWS la semilla la aplica el Custom Resource de `data-stack`. Este script es el
 * equivalente para el entorno local (`docker-compose` + LocalStack) y para re-sembrar
 * a mano sin redesplegar.
 *
 * Es IDEMPOTENTE: `ConditionExpression: attribute_not_exists(ingredient)`.
 * Ejecutarlo dos veces NO reinicia el stock. Para eso está `POST /api/v1/admin/reset`.
 *
 * Uso:
 *   node scripts/seed-inventory.mjs
 *   INVENTORY_TABLE=free-lunch-inventory AWS_ENDPOINT_URL=http://localhost:4566 \
 *     node scripts/seed-inventory.mjs
 */
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';

/** Lista cerrada del enunciado — espejo de `packages/contracts/src/ingredients.ts`. */
const INGREDIENTS = [
  'tomato', 'lemon', 'potato', 'rice', 'ketchup',
  'lettuce', 'onion', 'cheese', 'meat', 'chicken',
];

const INITIAL_STOCK_PER_INGREDIENT = Number(process.env.INITIAL_STOCK ?? 5);
const TABLE_NAME = process.env.INVENTORY_TABLE ?? 'free-lunch-inventory';
const ENDPOINT = process.env.AWS_ENDPOINT_URL ?? process.env.DYNAMODB_ENDPOINT;

const client = new DynamoDBClient({
  region: process.env.AWS_REGION ?? 'us-east-1',
  ...(ENDPOINT ? { endpoint: ENDPOINT } : {}),
});
const doc = DynamoDBDocumentClient.from(client);

async function main() {
  const now = new Date().toISOString();
  let created = 0;
  let preserved = 0;

  for (const ingredient of INGREDIENTS) {
    try {
      await doc.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            ingredient,
            quantity: INITIAL_STOCK_PER_INGREDIENT,
            totalConsumed: 0,
            totalPurchased: 0,
            updatedAt: now,
          },
          ConditionExpression: 'attribute_not_exists(ingredient)',
        }),
      );
      created += 1;
      console.log(`  + ${ingredient}: ${INITIAL_STOCK_PER_INGREDIENT} unidades`);
    } catch (error) {
      if (error?.name === 'ConditionalCheckFailedException') {
        preserved += 1;
        console.log(`  = ${ingredient}: ya existía, se respeta su cantidad actual`);
        continue;
      }
      throw error;
    }
  }

  console.log(
    `\nSemilla lista en "${TABLE_NAME}": ${created} creados, ${preserved} preservados ` +
      `(de ${INGREDIENTS.length} ingredientes).`,
  );
}

main().catch((error) => {
  console.error('Falló la semilla del inventario:', error);
  process.exitCode = 1;
});
