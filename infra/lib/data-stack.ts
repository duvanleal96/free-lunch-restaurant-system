import { CfnOutput, RemovalPolicy, Stack, StackProps } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import { Construct } from 'constructs';
import { INDEX_NAMES, IDEMPOTENCY_TTL_ATTRIBUTE, TABLE_NAMES } from './config';
import { InventorySeed } from './constructs/inventory-seed';

/**
 * Propiedades comunes a las 5 tablas.
 *
 * - `PAY_PER_REQUEST`: sin capacidad provisionada ociosa. Dentro del Always Free de 25 GB
 *   el costo real es USD 0.00 (ADR-0004, docs/DEPLOYMENT.md §1).
 * - Point-in-time recovery DESACTIVADO a propósito: es un cargo por GB/mes fuera del
 *   free tier y este sistema es una demo reproducible con `POST /api/v1/admin/reset`.
 * - `RemovalPolicy.DESTROY`: `cdk destroy` debe dejar la cuenta limpia.
 */
const COMMON_TABLE_PROPS = {
  billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
  removalPolicy: RemovalPolicy.DESTROY,
  pointInTimeRecovery: false,
  encryption: dynamodb.TableEncryption.AWS_MANAGED,
} as const;

/**
 * `data-stack`: las 5 tablas DynamoDB.
 *
 * Una tabla por microservicio (ADR-0004). El aislamiento NO es una convención:
 * se hace cumplir con IAM por función en `services-stack`.
 *
 * Servicios PROHIBIDOS deliberadamente ausentes: RDS, Aurora, ElastiCache.
 *
 * ### Catálogo de índices — cada GSI con el patrón de acceso que lo justifica
 *
 * | Tabla       | Índice              | Claves                   | Patrón de acceso                                   |
 * |-------------|---------------------|--------------------------|----------------------------------------------------|
 * | `orders`    | `byIdempotencyKey`  | `idempotencyKey`         | CRITERIO-1.3 — doble clic devuelve el mismo orderId |
 * | `orders`    | `byCreatedAt`       | `status` + `createdAt`   | Historial por estado ordenado por fecha (sin Scan)  |
 * | `dishes`    | `byOrder`           | `orderId` + `createdAt`  | `GET /api/v1/orders/{id}` con sus platos            |
 * | `dishes`    | `byStatus`          | `status` + `updatedAt`   | Bloque "órdenes en preparación" del dashboard       |
 * | `purchases` | `byIngredient`      | `ingredient`+`createdAt` | Historial de compras filtrado por ingrediente       |
 * | `inventory` | — (ninguno)         | —                        | 10 ítems: `BatchGetItem` por clave, un GSI sobraría |
 * | `idempotency`| — (TTL)            | —                        | Lookup por `pk`; TTL limpia a las 24 h              |
 */
export class DataStack extends Stack {
  public readonly ordersTable: dynamodb.Table;
  public readonly dishesTable: dynamodb.Table;
  public readonly inventoryTable: dynamodb.Table;
  public readonly purchasesTable: dynamodb.Table;
  public readonly idempotencyTable: dynamodb.Table;

  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // ---------------------------------------------------------------- orders
    this.ordersTable = new dynamodb.Table(this, 'OrdersTable', {
      ...COMMON_TABLE_PROPS,
      tableName: TABLE_NAMES.orders,
      partitionKey: { name: 'orderId', type: dynamodb.AttributeType.STRING },
    });

    // CRITERIO-1.3: el doble clic llega con el mismo Idempotency-Key. Hay que resolver
    // key -> orden existente y devolver EL MISMO cuerpo (orderId, quantity, status,
    // createdAt), por eso la proyección es ALL: evita un GetItem adicional por lectura.
    this.ordersTable.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES.ordersByIdempotencyKey,
      partitionKey: { name: 'idempotencyKey', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // "Historial de pedidos" (HU-03) y `GET /api/v1/orders` paginado: Query por estado
    // ordenada descendente por createdAt. Son 4 estados posibles, así que el historial
    // completo se arma con 4 Query acotadas — nunca con un Scan.
    this.ordersTable.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES.ordersByCreatedAt,
      partitionKey: { name: 'status', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // ---------------------------------------------------------------- dishes
    this.dishesTable = new dynamodb.Table(this, 'DishesTable', {
      ...COMMON_TABLE_PROPS,
      tableName: TABLE_NAMES.dishes,
      partitionKey: { name: 'dishId', type: dynamodb.AttributeType.STRING },
    });

    // `GET /api/v1/orders/{orderId}` devuelve la orden con sus N platos en orden de creación.
    // Proyección ALL: la respuesta expone el plato completo (recipeId, status, deliveredAt).
    this.dishesTable.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES.dishesByOrder,
      partitionKey: { name: 'orderId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // Bloque "órdenes en preparación" del dashboard (CRITERIO-3.1), refrescado cada 2 s
    // (CRITERIO-3.2). Es la lectura más caliente del sistema: proyección INCLUDE con los
    // 2 atributos que la UI necesita además de las claves, para no pagar WCU de más en
    // cada transición de estado del plato.
    this.dishesTable.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES.dishesByStatus,
      partitionKey: { name: 'status', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'updatedAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.INCLUDE,
      // `createdAt` y `deliveredAt` NO son opcionales: sin ellas `sampleDelivered`
      // falla con ValidationException al calcular el p95 de entrega del dashboard.
      // La proyección sigue siendo mínima: 4 atributos, no la tabla entera.
      // La proyección debe cubrir TODO lo que `DishResponseSchema` exige. Si falta un
      // campo, `safeParse` falla y el dashboard descarta el plato en silencio: la
      // cocina aparece vacía aunque haya decenas de platos en preparación.
      nonKeyAttributes: ['orderId', 'recipeId', 'createdAt', 'deliveredAt', 'attempts'],
    });

    // ------------------------------------------------------------- inventory
    // Solo 10 ítems, uno por ingrediente. Sin GSI: todo acceso es por clave primaria
    // (`GetItem`, `BatchGetItem`, `TransactWriteItems`). Un índice aquí sería un índice
    // sin patrón de acceso, prohibido por `.claude/rules/database.md`.
    this.inventoryTable = new dynamodb.Table(this, 'InventoryTable', {
      ...COMMON_TABLE_PROPS,
      tableName: TABLE_NAMES.inventory,
      partitionKey: { name: 'ingredient', type: dynamodb.AttributeType.STRING },
    });

    // RN-01 — semilla idempotente: 5 unidades de cada uno de los 10 ingredientes.
    new InventorySeed(this, 'InventorySeed', { table: this.inventoryTable });

    // ------------------------------------------------------------- purchases
    this.purchasesTable = new dynamodb.Table(this, 'PurchasesTable', {
      ...COMMON_TABLE_PROPS,
      tableName: TABLE_NAMES.purchases,
      partitionKey: { name: 'purchaseId', type: dynamodb.AttributeType.STRING },
    });

    // RN-09: toda compra se registra, exitosa o no. El dashboard muestra el historial y
    // la IA calcula la tasa de acierto por ingrediente -> Query por ingrediente, más
    // reciente primero. Proyección ALL: el historial muestra quantitySold, status y latencyMs.
    this.purchasesTable.addGlobalSecondaryIndex({
      indexName: INDEX_NAMES.purchasesByIngredient,
      partitionKey: { name: 'ingredient', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'createdAt', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // ----------------------------------------------------------- idempotency
    // Tabla compartida SOLO a nivel de infraestructura (ADR-0004): no guarda dominio,
    // guarda `<servicio>#<eventId>`. El TTL la mantiene vacía sola: sin TTL crecería
    // sin tope y acabaría saliendo del Always Free de 25 GB.
    this.idempotencyTable = new dynamodb.Table(this, 'IdempotencyTable', {
      ...COMMON_TABLE_PROPS,
      tableName: TABLE_NAMES.idempotency,
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      timeToLiveAttribute: IDEMPOTENCY_TTL_ATTRIBUTE,
    });

    for (const [name, table] of Object.entries(this.tables)) {
      new CfnOutput(this, `${name}TableName`, { value: table.tableName });
    }
  }

  public get tables(): Record<string, dynamodb.Table> {
    return {
      Orders: this.ordersTable,
      Dishes: this.dishesTable,
      Inventory: this.inventoryTable,
      Purchases: this.purchasesTable,
      Idempotency: this.idempotencyTable,
    };
  }
}
