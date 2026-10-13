import { HttpApi, HttpMethod as ApiHttpMethod, CorsHttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import { CfnOutput, Duration, Stack, StackProps } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { Construct } from 'constructs';
import { RESERVED_CONCURRENCY, ServiceName, QUEUE_SPECS } from './config';
import { MicroserviceConstruct } from './constructs/microservice';
import { DataStack } from './data-stack';
import { MessagingStack } from './messaging-stack';

/** Una Lambda con el nombre de su servicio. */
export interface NamedFunction {
  readonly name: string;
  readonly fn: lambda.Function;
}

export interface ServicesStackProps extends StackProps {
  readonly data: DataStack;
  readonly messaging: MessagingStack;
  /** Origen del dashboard para CORS. `*` solo en desarrollo. */
  readonly dashboardOrigin: string;
  /** Nombre del parámetro SSM SecureString con la API key de Gemini. */
  readonly geminiApiKeyParameter: string;
  readonly marketApiBaseUrl: string;
  readonly consumerTimeout: Duration;
  /**
   * `false` deja los 4 event sources creados pero apagados. Ver el comentario de
   * `queueEnabled` en `MicroserviceConstruct`: un despliegue ocioso con las 4 colas
   * encendidas cuesta ~USD 0.80/mes solo en long-polling de SQS.
   */
  readonly eventSourcesEnabled: boolean;
  /**
   * `false` en cuentas con el tope de concurrencia por defecto (10). Sin reserva, el
   * guardrail contra un bucle descontrolado lo cubren el presupuesto de USD 1 y los
   * event sources apagados entre demos.
   */
  readonly reserveConcurrency: boolean;
}

/**
 * `services-stack`: las 5 funciones Lambda (Node.js 22, ARM64, FUERA de VPC).
 *
 * ### Matriz de permisos — el aislamiento se hace cumplir, no se confía
 *
 * | Función       | Escribe        | Lee (excepción documentada)            | Publica | Consume                 |
 * |---------------|----------------|----------------------------------------|---------|-------------------------|
 * | `orders`      | `orders`       | `dishes`, `inventory`, `purchases`     | topic   | `order-progress`        |
 * | `kitchen`     | `dishes`       | —                                      | topic   | `dish-lifecycle`        |
 * | `warehouse`   | `inventory`    | —                                      | topic   | `ingredient-reservation`|
 * | `market`      | `purchases`    | `inventory` (solo `GetItem`)           | topic   | `ingredient-purchase`   |
 * | `ai-insights` | — (nada)       | las 4 tablas de dominio                | —       | —                       |
 *
 * Invariantes verificables en el template sintetizado:
 * - `kitchen` NO aparece en ninguna política sobre la tabla `inventory`.
 * - Ninguna función tiene acción de escritura sobre una tabla ajena.
 * - `ai-insights` no tiene NINGUNA acción de escritura (CRITERIO-4.5: ni siquiera una
 *   inyección de prompt exitosa podría borrar el inventario; la herramienta no existe
 *   y el permiso tampoco).
 * - Nadie tiene `dynamodb:Scan` (ver `lib/iam.ts`).
 */
export class ServicesStack extends Stack {
  public readonly services: Record<ServiceName, MicroserviceConstruct>;

  constructor(scope: Construct, id: string, props: ServicesStackProps) {
    super(scope, id, props);

    const { data, messaging } = props;
    const topic = messaging.topic;
    const idempotencyTable = data.idempotencyTable;
    const origins = [props.dashboardOrigin];
    const byKey = Object.fromEntries(QUEUE_SPECS.map((s) => [s.key, s]));

    // ------------------------------------------------------------- orders
    // Dueño de `orders`. Además es el agregador de lectura del dashboard
    // (`GET /api/v1/dashboard`, `/inventory`, `/purchases`): necesita LEER las otras
    // tablas de dominio. Es la única excepción con varias tablas, es estrictamente de
    // lectura y está acotada a Query/GetItem/BatchGetItem — nunca Scan, nunca escritura.
    const orders = new MicroserviceConstruct(this, 'Orders', {
      serviceName: 'orders',
      description: 'API pública: pedidos, dashboard agregado y contadores de la jornada',
      ownTable: data.ordersTable,
      ownTableEnvVar: 'ORDERS_TABLE',
      readOnlyTables: [
        { table: data.dishesTable, reason: 'GET /orders/{id} y bloque "en preparación"' },
        { table: data.inventoryTable, reason: 'GET /inventory y bloque de inventario' },
        { table: data.purchasesTable, reason: 'GET /purchases e historial de compras' },
      ],
      idempotencyTable,
      eventsTopic: topic,
      queue: messaging.queues.orderProgress.queue,
      queueMaxConcurrency: byKey.orderProgress!.maxConcurrency,
      queueEnabled: props.eventSourcesEnabled,
      reservedConcurrency: props.reserveConcurrency ? RESERVED_CONCURRENCY.orders : undefined,
      memorySize: 512,
      timeout: props.consumerTimeout,
      environment: {
        DISHES_TABLE: data.dishesTable.tableName,
        INVENTORY_TABLE: data.inventoryTable.tableName,
        PURCHASES_TABLE: data.purchasesTable.tableName,
      },
      functionUrl: {
        allowedOrigins: origins,
        allowedMethods: [lambda.HttpMethod.GET, lambda.HttpMethod.POST],
      },
    });

    // `POST /api/v1/admin/reset` devuelve el inventario a 5 unidades por ingrediente.
    // Es la ÚNICA escritura de `orders` sobre una tabla ajena y está acotada a `UpdateItem`
    // sobre `inventory`: no puede borrar ítems ni tocar `dishes` ni `purchases`.
    orders.fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'AdminResetInventory',
        actions: ['dynamodb:UpdateItem'],
        resources: [data.inventoryTable.tableArn],
      }),
    );

    // ------------------------------------------------------------ kitchen
    // Dueño de `dishes`. SIN acceso a `inventory`: pide la reserva por evento
    // (`DishCreated`) y espera `IngredientsReserved`. Es el caso de prueba del aislamiento.
    const kitchen = new MicroserviceConstruct(this, 'Kitchen', {
      serviceName: 'kitchen',
      description: 'Asigna receta aleatoria y orquesta la saga del plato',
      ownTable: data.dishesTable,
      ownTableEnvVar: 'DISHES_TABLE',
      idempotencyTable,
      eventsTopic: topic,
      queue: messaging.queues.dishLifecycle.queue,
      queueMaxConcurrency: byKey.dishLifecycle!.maxConcurrency,
      queueEnabled: props.eventSourcesEnabled,
      reservedConcurrency: props.reserveConcurrency ? RESERVED_CONCURRENCY.kitchen : undefined,
      memorySize: 512,
      timeout: props.consumerTimeout,
    });

    // ---------------------------------------------------------- warehouse
    // Dueño EXCLUSIVO de `inventory`. Es el único con escritura sobre el stock:
    // la reserva todo-o-nada (`TransactWriteItems`) y la reposición (`ADD`) viven aquí.
    const warehouse = new MicroserviceConstruct(this, 'Warehouse', {
      serviceName: 'warehouse',
      description: 'Bodega: reserva atómica todo-o-nada y reposición del inventario',
      ownTable: data.inventoryTable,
      ownTableEnvVar: 'INVENTORY_TABLE',
      idempotencyTable,
      eventsTopic: topic,
      queue: messaging.queues.ingredientReservation.queue,
      queueMaxConcurrency: byKey.ingredientReservation!.maxConcurrency,
      queueEnabled: props.eventSourcesEnabled,
      reservedConcurrency: props.reserveConcurrency ? RESERVED_CONCURRENCY.warehouse : undefined,
      // Republica a su propia cola para esperar ingredientes (ver construct).
      allowRecursion: true,
      environment: {
        // Tope FINITO de espera por ingredientes.
        //
        // El servicio usa 0 = ilimitado por defecto, para cumplir RN-08 al pie de la
        // letra: `quantitySold: 0` nunca debe fallar un plato. Pero un bucle sin tope
        // MÁS `recursiveLoop: ALLOW` deja el sistema sin ninguna red: AWS ya no corta y
        // nosotros tampoco. Con el backoff de 4 s, 150 intentos son ~10 minutos de
        // espera antes de rendirse, y al fallar la saga compensa devolviendo los
        // ingredientes ya reservados (ADR-0005).
        MAX_RESERVE_ATTEMPTS: '150',
      },
      memorySize: 512,
      timeout: props.consumerTimeout,
    });

    // ------------------------------------------------------------- market
    // Dueño de `purchases`. Lectura de `inventory` acotada a `GetItem`/`BatchGetItem`:
    // CRITERIO-2.7 exige releer el stock antes de llamar a la plaza para descartar la
    // compra si otra ya cubrió el faltante. Sin escritura: repone `warehouse` al recibir
    // `IngredientsPurchased`.
    const market = new MicroserviceConstruct(this, 'Market', {
      serviceName: 'market',
      description: 'Compra en la plaza de mercado con circuit breaker y single-flight',
      ownTable: data.purchasesTable,
      ownTableEnvVar: 'PURCHASES_TABLE',
      readOnlyTables: [
        {
          table: data.inventoryTable,
          reason: 'CRITERIO-2.7 — releer el stock antes de comprar (single-flight)',
        },
      ],
      idempotencyTable,
      eventsTopic: topic,
      queue: messaging.queues.ingredientPurchase.queue,
      queueMaxConcurrency: byKey.ingredientPurchase!.maxConcurrency,
      queueEnabled: props.eventSourcesEnabled,
      reservedConcurrency: props.reserveConcurrency ? RESERVED_CONCURRENCY.market : undefined,
      // Republica a su propia cola para esperar ingredientes (ver construct).
      allowRecursion: true,
      memorySize: 512,
      // La plaza tiene timeout de 5 s y hasta 3 reintentos con backoff: 30 s alcanza.
      timeout: props.consumerTimeout,
      environment: {
        MARKET_API_BASE_URL: props.marketApiBaseUrl,
        MARKET_TIMEOUT_MS: '5000',
        MARKET_MAX_RETRIES: '3',
        MARKET_CIRCUIT_BREAKER_MS: '30000',
        INVENTORY_TABLE: data.inventoryTable.tableName,
      },
    });

    // -------------------------------------------------------- ai-insights
    // CERO acceso a DynamoDB, ni siquiera de lectura. El servicio consume los datos
    // por la API pública de `orders` (`DASHBOARD_API_URL`), que es lo que exige
    // database-per-service y lo que su propio puerto `RestaurantDataReader` documenta.
    //
    // Antes se le concedía lectura sobre las 4 tablas y se le inyectaban sus nombres:
    // permisos y configuración que el código nunca usaba. Un permiso que nadie ejerce
    // es superficie de ataque gratis, y además refuerza CRITERIO-4.5: una inyección de
    // prompt no puede tocar el inventario porque el permiso sencillamente no existe.
    const aiInsights = new MicroserviceConstruct(this, 'AiInsights', {
      serviceName: 'ai-insights',
      description: 'Briefing y copiloto del gerente. Sin acceso directo a datos',
      reservedConcurrency: props.reserveConcurrency ? RESERVED_CONCURRENCY['ai-insights'] : undefined,
      memorySize: 1024,
      // Gemini puede tardar; CRITERIO-4.1 exige respuesta en < 10 s.
      timeout: Duration.seconds(25),
      environment: {
        GEMINI_API_KEY_PARAM: props.geminiApiKeyParameter,
        GEMINI_MODEL: 'gemini-3.1-flash-lite',
        // El presupuesto de reintentos DEBE caber en el timeout de la Lambda.
        //
        // Con los 10 s por defecto, el peor caso eran 3 intentos x 10 s + 1.2 s de
        // backoff = 31.2 s, por encima de los 25 s de la función: cuando Gemini iba
        // lento la Lambda moría de timeout. Gemini NO acepta menos de 10 s, así que el
        // ajuste va por el otro lado: 2 intentos en vez de 3 (ver el adaptador).
        // Peor caso: 2 x 10 s + 0.4 s = 20.4 s, con margen dentro de los 25 s.
        GEMINI_TIMEOUT_MS: '10000',
        BRIEFING_CACHE_TTL_MS: '60000',
        DASHBOARD_API_URL: orders.url!.url,
      },
      functionUrl: {
        allowedOrigins: origins,
        allowedMethods: [lambda.HttpMethod.POST],
      },
    });

    // La API key vive en SSM Parameter Store (Standard, USD 0), nunca en el repo.
    // Permiso acotado a ESE parámetro, no a `/free-lunch/*`.
    aiInsights.fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ReadGeminiApiKey',
        actions: ['ssm:GetParameter'],
        resources: [
          `arn:${this.partition}:ssm:${this.region}:${this.account}:parameter${props.geminiApiKeyParameter}`,
        ],
      }),
    );
    aiInsights.fn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'DecryptGeminiApiKey',
        actions: ['kms:Decrypt'],
        resources: [`arn:${this.partition}:kms:${this.region}:${this.account}:alias/aws/ssm`],
      }),
    );

    this.services = { orders, kitchen, warehouse, market, 'ai-insights': aiInsights };

    // ------------------------------------------------------------ API pública
    //
    // HTTP API en lugar de las Function URLs.
    //
    // Las Function URLs eran la opción preferida —gratis de por vida, sin free tier que
    // caduque— pero las cuentas AWS nuevas traen activado el bloqueo de acceso público
    // de Lambda: la URL responde 403 ANTES de llegar a la función, aunque el `AuthType`
    // sea NONE y la política de recursos permita `Principal: *`. Ese bloqueo no se
    // puede desactivar desde el SDK (no existe la operación en el CLI v1, v2 ni boto3)
    // y la consola no siempre ofrece el conmutador.
    //
    // HTTP API no tiene ese bloqueo. Su free tier es de 1M peticiones/mes durante 12
    // meses y después cuesta USD 1.00 por millón: a este volumen, centavos. Ver ADR-0006.
    const httpApi = new HttpApi(this, 'PublicApi', {
      apiName: 'free-lunch-api',
      description: 'API pública del sistema de almuerzo gratis',
      corsPreflight: {
        allowOrigins: origins,
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.OPTIONS],
        allowHeaders: ['content-type', 'idempotency-key', 'if-none-match'],
        maxAge: Duration.hours(1),
      },
    });

    // El asistente va primero: las rutas se evalúan de la más específica a la más
    // general, y `/api/v1/{proxy+}` de orders capturaría también `/api/v1/ai/...`.
    httpApi.addRoutes({
      path: '/api/v1/ai/{proxy+}',
      methods: [ApiHttpMethod.ANY],
      integration: new HttpLambdaIntegration('AiIntegration', aiInsights.fn),
    });
    httpApi.addRoutes({
      path: '/{proxy+}',
      methods: [ApiHttpMethod.ANY],
      integration: new HttpLambdaIntegration('OrdersIntegration', orders.fn),
    });

    // El asistente consume la API pública de `orders`, y debe hacerlo por el HTTP API:
    // la Function URL está bloqueada en cuentas nuevas y le devolvería 403. Se asigna
    // DESPUÉS de crear el HTTP API porque antes su endpoint no existe.
    aiInsights.fn.addEnvironment('DASHBOARD_API_URL', httpApi.apiEndpoint);

    new CfnOutput(this, 'ApiUrl', {
      value: httpApi.apiEndpoint,
      description: 'API pública del sistema (HTTP API). Es la URL que se comparte.',
    });
    new CfnOutput(this, 'OrdersFunctionUrl', {
      value: orders.url!.url,
      description: 'Function URL de orders (bloqueada en cuentas nuevas; se conserva como alternativa)',
    });
    new CfnOutput(this, 'AiFunctionUrl', {
      value: aiInsights.url!.url,
      description: 'Function URL del asistente (misma limitación)',
    });
  }

  /** Funciones con su nombre de servicio, para que `observability-stack` las etiquete. */
  public get namedFunctions(): NamedFunction[] {
    return Object.entries(this.services).map(([name, service]) => ({
      name,
      fn: service.fn,
    }));
  }
}
