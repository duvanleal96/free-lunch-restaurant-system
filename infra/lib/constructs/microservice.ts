import * as fs from 'fs';
import * as path from 'path';
import { Duration, RemovalPolicy } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { APP_PREFIX, ServiceName } from '../config';
import { grantIdempotencyAccess, grantTableRead, grantTableReadWrite } from '../iam';

/** Tabla ajena que este servicio puede LEER, con el motivo que lo justifica. */
export interface ReadOnlyTableGrant {
  readonly table: dynamodb.Table;
  /** Por qué existe la excepción a database-per-service. Obligatorio. */
  readonly reason: string;
}

export interface MicroserviceProps {
  readonly serviceName: ServiceName;
  readonly description: string;
  /** Tabla de la que este servicio es dueño exclusivo (lectura + escritura). */
  readonly ownTable?: dynamodb.Table;
  /** Nombre de la variable de entorno con la tabla propia. Ej.: `ORDERS_TABLE`. */
  readonly ownTableEnvVar?: string;
  /** Excepciones de SOLO lectura sobre tablas ajenas. Cada una con su motivo. */
  readonly readOnlyTables?: readonly ReadOnlyTableGrant[];
  /** Tabla de idempotencia compartida (solo-infra). */
  readonly idempotencyTable?: dynamodb.Table;
  /** Topic SNS FIFO al que puede publicar. */
  readonly eventsTopic?: sns.Topic;
  /** Cola SQS FIFO que consume (event source). */
  readonly queue?: sqs.Queue;
  readonly queueMaxConcurrency?: number;
  /**
   * Permite dejar el event source creado pero APAGADO.
   *
   * Motivo de costo medido: un event source mapping de SQS mantiene ~5 long-polls
   * permanentes de 20 s por cola, es decir ~648.000 ReceiveMessage/mes por cola aunque
   * no llegue ni un mensaje. Con 4 colas son ~2,6 M/mes contra 1 M del Always Free:
   * ~USD 0.80/mes de SQS FIFO SOLO por estar encendido sin tráfico. Es el mayor costo
   * real del sistema. Apagarlo entre demos deja la cuenta en USD 0.00 exacto.
   */
  readonly queueEnabled?: boolean;
  /**
   * Concurrencia reservada, o `undefined` para no reservar.
   *
   * Las cuentas AWS nuevas arrancan con un tope de 10 ejecuciones concurrentes en toda
   * la cuenta, y Lambda exige dejar al menos 10 SIN reservar. Con ese tope no se puede
   * reservar nada: el despliegue falla con
   * «decreases account's UnreservedConcurrentExecution below its minimum value of [10]».
   */
  readonly reservedConcurrency: number | undefined;
  /**
   * `true` para los servicios que REPUBLICAN a su propia cola como mecanismo de espera.
   *
   * AWS detecta ese patrón como bucle recursivo y corta las invocaciones a las 16
   * iteraciones (`RecursiveInvocationsDropped`). Nos pasó en producción: un plato que
   * esperaba un ingrediente murió en el intento 17 porque AWS mató el bucle.
   *
   * Permitirlo exige poner nuestro propio tope: ver `MAX_RESERVE_ATTEMPTS`.
   */
  readonly allowRecursion?: boolean;
  readonly memorySize?: number;
  readonly timeout?: Duration;
  readonly environment?: Record<string, string>;
  /** Solo `orders` y `ai-insights` exponen HTTP (ARCHITECTURE.md §2). */
  readonly functionUrl?: {
    readonly allowedOrigins: string[];
    readonly allowedMethods: lambda.HttpMethod[];
  };
}

/**
 * Un microservicio del sistema, declarado SIEMPRE igual.
 *
 * El construct existe para que las 5 funciones compartan, por construcción:
 *
 * 1. **IAM de mínimo privilegio** — rol propio por función, sin roles compartidos.
 *    `kitchen` no tiene ni puede tener permiso sobre la tabla `inventory`.
 * 2. **Logs con retención de 7 días** — el default de CloudWatch es "para siempre"
 *    y es la fuga de costo silenciosa más común (docs/DEPLOYMENT.md §5).
 * 3. **DLQ** — vía el event source SQS, con `maxReceiveCount: 3`.
 * 4. **Variables de entorno consistentes** — mismo nombre, misma semántica.
 * 5. **`reservedConcurrency`** — un bucle infinito no puede vaciar el free tier.
 *
 * ### Guardrails de costo que este construct impone
 * - **Las Lambdas NO llevan `vpc`.** La propiedad no se expone a propósito: una Lambda
 *   en subred privada que debe llamar a la plaza de mercado exige NAT Gateway (~USD 32/mes)
 *   y rompe el objetivo de USD 0.00 por sí sola (spec §2 nota 10).
 * - `ARM_64` (Graviton): ~20 % más barato por GB-segundo que x86.
 * - Sin provisioned concurrency (cargo por hora incluso ocioso).
 */
export class MicroserviceConstruct extends Construct {
  public readonly fn: lambda.Function;
  public readonly logGroup: logs.LogGroup;
  public readonly role: iam.Role;
  public readonly url?: lambda.FunctionUrl;

  constructor(scope: Construct, id: string, props: MicroserviceProps) {
    super(scope, id);

    const { serviceName } = props;

    this.logGroup = new logs.LogGroup(this, 'Logs', {
      logGroupName: `/aws/lambda/${APP_PREFIX}-${serviceName}`,
      // Guardrail de costo #1: 7 días. Sin esto los logs se guardan indefinidamente.
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // Rol EXCLUSIVO de esta función. No hay rol compartido entre servicios: el
    // aislamiento database-per-service (ADR-0004) se hace cumplir aquí.
    this.role = new iam.Role(this, 'Role', {
      roleName: `${APP_PREFIX}-${serviceName}-role`,
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      description: `Mínimo privilegio para ${serviceName}. ${props.description}`,
    });

    // Logs: solo sobre SU grupo de logs, no sobre `*`.
    this.logGroup.grantWrite(this.role);

    const environment: Record<string, string> = {
      SERVICE_NAME: serviceName,
      LOG_LEVEL: 'info',
      NODE_OPTIONS: '--enable-source-maps',
      ...(props.environment ?? {}),
    };

    if (props.ownTable && props.ownTableEnvVar) {
      environment[props.ownTableEnvVar] = props.ownTable.tableName;
    }
    if (props.idempotencyTable) {
      environment.IDEMPOTENCY_TABLE = props.idempotencyTable.tableName;
    }
    if (props.eventsTopic) {
      environment.EVENTS_TOPIC_ARN = props.eventsTopic.topicArn;
    }
    if (props.queue) {
      environment.INBOUND_QUEUE_URL = props.queue.queueUrl;
    }

    this.fn = new lambda.Function(this, 'Function', {
      functionName: `${APP_PREFIX}-${serviceName}`,
      description: props.description,
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code: resolveServiceCode(serviceName),
      memorySize: props.memorySize ?? 512,
      timeout: props.timeout ?? Duration.seconds(30),
      // Guardrail de costo #2: tope duro de concurrencia por función.
      ...(props.allowRecursion === true
        ? { recursiveLoop: lambda.RecursiveLoop.ALLOW }
        : {}),
      ...(props.reservedConcurrency !== undefined
        ? { reservedConcurrentExecutions: props.reservedConcurrency }
        : {}),
      role: this.role,
      logGroup: this.logGroup,
      environment,
      tracing: lambda.Tracing.ACTIVE,
      // NO hay `vpc:` aquí. Es intencional. Ver el comentario de clase.
    });

    // ------------------------------------------------------------- permisos
    if (props.ownTable) {
      grantTableReadWrite(props.ownTable, this.fn);
    }

    for (const grant of props.readOnlyTables ?? []) {
      // Excepción explícita y solo-lectura. Nunca se concede escritura sobre una
      // tabla ajena: el dueño es el único que muta su propio estado.
      grantTableRead(grant.table, this.fn);
    }

    if (props.idempotencyTable) {
      grantIdempotencyAccess(props.idempotencyTable, this.fn);
    }

    if (props.eventsTopic) {
      props.eventsTopic.grantPublish(this.fn);
    }

    if (props.queue) {
      this.fn.addEventSource(
        new SqsEventSource(props.queue, {
          batchSize: 10,
          // Un mensaje envenenado no reprocesa el lote entero: solo él va a la DLQ.
          reportBatchItemFailures: true,
          maxConcurrency: props.queueMaxConcurrency ?? 10,
          enabled: props.queueEnabled ?? true,
        }),
      );
    }

    if (props.functionUrl) {
      this.url = this.fn.addFunctionUrl({
        // Function URL pública: es la API del reto. Gratis, a diferencia de
        // API Gateway (free tier de solo 12 meses) y de un ALB (~USD 16/mes).
        authType: lambda.FunctionUrlAuthType.NONE,
        cors: {
          allowedOrigins: props.functionUrl.allowedOrigins,
          allowedMethods: props.functionUrl.allowedMethods,
          allowedHeaders: ['content-type', 'idempotency-key', 'if-none-match'],
          exposedHeaders: ['etag'],
          maxAge: Duration.hours(1),
        },
      });
    }
  }
}

/**
 * Resuelve el bundle del servicio.
 *
 * `services/<name>/dist` lo produce esbuild en el pipeline. Mientras el backend aún no
 * ha compilado (los agentes trabajan en paralelo) se usa un stub que responde 503, para
 * que `cdk synth` y `cdk diff` sigan funcionando y la revisión de infraestructura no
 * dependa del estado del build.
 */
function resolveServiceCode(serviceName: ServiceName): lambda.Code {
  const dist = path.resolve(__dirname, '..', '..', '..', 'services', serviceName, 'dist');

  if (fs.existsSync(path.join(dist, 'index.js')) || fs.existsSync(path.join(dist, 'index.mjs'))) {
    return lambda.Code.fromAsset(dist);
  }

  return lambda.Code.fromInline(
    [
      '// STUB — services/' + serviceName + '/dist aún no existe.',
      'exports.handler = async () => ({',
      '  statusCode: 503,',
      '  headers: { "content-type": "application/json" },',
      '  body: JSON.stringify({ error: { code: "NOT_DEPLOYED",',
      '    message: "El bundle de ' + serviceName + ' no se ha compilado todavía.",',
      '    traceId: "stub" } }),',
      '});',
    ].join('\n'),
  );
}
