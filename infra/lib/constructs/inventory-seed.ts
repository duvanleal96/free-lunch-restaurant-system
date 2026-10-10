import * as path from 'path';
import { CustomResource, Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { INITIAL_STOCK_PER_INGREDIENT } from '../config';

export interface InventorySeedProps {
  readonly table: dynamodb.ITable;
  readonly initialStock?: number;
}

/**
 * Semilla del inventario como Custom Resource (RN-01).
 *
 * Es idempotente por `ConditionExpression: attribute_not_exists(ingredient)`:
 * un redespliegue NO reinicia el inventario (docs/DEPLOYMENT.md §7).
 *
 * IAM: la función solo puede hacer `PutItem` sobre la tabla `inventory`. No tiene
 * `UpdateItem`, `DeleteItem` ni `Scan` — no puede alterar el estado de una demo en curso.
 */
export class InventorySeed extends Construct {
  constructor(scope: Construct, id: string, props: InventorySeedProps) {
    super(scope, id);

    const logGroup = new logs.LogGroup(this, 'Logs', {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const role = new iam.Role(this, 'Role', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: 'Semilla del inventario: PutItem condicional, nada más',
    });

    logGroup.grantWrite(role);

    role.addToPolicy(
      new iam.PolicyStatement({
        actions: ['dynamodb:PutItem'],
        resources: [props.table.tableArn],
      }),
    );

    const fn = new lambda.Function(this, 'Function', {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', '..', 'lambda', 'seed-inventory')),
      memorySize: 256,
      timeout: Duration.seconds(60),
      role,
      logGroup,
      environment: { NODE_OPTIONS: '--enable-source-maps' },
    });

    const resource = new CustomResource(this, 'Resource', {
      serviceToken: fn.functionArn,
      properties: {
        TableName: props.table.tableName,
        InitialStock: props.initialStock ?? INITIAL_STOCK_PER_INGREDIENT,
      },
    });

    resource.node.addDependency(fn);
  }
}
