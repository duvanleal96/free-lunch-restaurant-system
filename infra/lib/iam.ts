import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';

/**
 * Acciones de lectura permitidas. **`dynamodb:Scan` está deliberadamente fuera**:
 * `.claude/rules/database.md` lo prohíbe en rutas servidas al usuario, y la forma de
 * garantizarlo es no conceder el permiso, no confiar en que nadie lo llame.
 */
export const DDB_READ_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:ConditionCheckItem',
  'dynamodb:DescribeTable',
];

/**
 * Acciones de escritura. `TransactWriteItems` no es una acción IAM: DynamoDB evalúa
 * `PutItem` / `UpdateItem` / `DeleteItem` / `ConditionCheckItem` ítem por ítem,
 * que es justo lo que necesita la reserva todo-o-nada (RN-12).
 */
export const DDB_WRITE_ACTIONS = [
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
];

export interface TableGrantOptions {
  /** Incluir los GSIs de la tabla en el recurso. Solo tiene sentido con lectura. */
  readonly includeIndexes?: boolean;
}

function tableResources(table: dynamodb.ITable, includeIndexes: boolean): string[] {
  return includeIndexes ? [table.tableArn, `${table.tableArn}/index/*`] : [table.tableArn];
}

/** Lectura sin `Scan`, opcionalmente sobre los GSIs. */
export function grantTableRead(
  table: dynamodb.ITable,
  grantee: iam.IGrantable,
  options: TableGrantOptions = {},
): void {
  grantee.grantPrincipal.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: `Read${table.node.id}`,
      actions: DDB_READ_ACTIONS,
      resources: tableResources(table, options.includeIndexes ?? true),
    }),
  );
}

/** Lectura + escritura sobre la tabla propia del servicio. Sigue sin `Scan`. */
export function grantTableReadWrite(
  table: dynamodb.ITable,
  grantee: iam.IGrantable,
  options: TableGrantOptions = {},
): void {
  grantee.grantPrincipal.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: `Own${table.node.id}`,
      actions: [...DDB_READ_ACTIONS, ...DDB_WRITE_ACTIONS],
      resources: tableResources(table, options.includeIndexes ?? true),
    }),
  );
}

/**
 * Tabla de idempotencia: el patrón es `PutItem` condicional + `GetItem`.
 * Sin `Query`, sin `Scan` y sin `BatchWriteItem`: nadie puede vaciarla de golpe.
 */
export function grantIdempotencyAccess(table: dynamodb.ITable, grantee: iam.IGrantable): void {
  grantee.grantPrincipal.addToPrincipalPolicy(
    new iam.PolicyStatement({
      sid: 'IdempotencyStore',
      actions: ['dynamodb:PutItem', 'dynamodb:GetItem', 'dynamodb:DeleteItem'],
      resources: [table.tableArn],
    }),
  );
}
