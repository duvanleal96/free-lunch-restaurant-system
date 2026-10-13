#!/usr/bin/env node
import { App, Aspects, Duration, IAspect, Tags } from 'aws-cdk-lib';
import { CfnFunction } from 'aws-cdk-lib/aws-lambda';
import { IConstruct } from 'constructs';
import { APP_PREFIX, DEFAULT_REGION } from '../lib/config';
import { DataStack } from '../lib/data-stack';
import { MessagingStack } from '../lib/messaging-stack';
import { ObservabilityStack } from '../lib/observability-stack';
import { ServicesStack } from '../lib/services-stack';

const app = new App();

/**
 * Región FIJADA a `us-east-1` (docs/DEPLOYMENT.md §1): menor latencia hacia
 * recruitment.alegra.com y única región donde existe la métrica `AWS/Billing`
 * que usa la alarma de facturación. NO se toma de `CDK_DEFAULT_REGION` para que
 * el perfil de AWS de quien despliega no cambie la topología sin querer.
 */
const env = {
  account: process.env.CDK_DEFAULT_ACCOUNT,
  region: (app.node.tryGetContext('region') as string | undefined) ?? DEFAULT_REGION,
};

const alertEmail = (app.node.tryGetContext('alertEmail') as string | undefined) ?? '';

if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alertEmail)) {
  // El budget de USD 1 es el guardrail #1 del proyecto: sin destinatario no sirve.
  throw new Error(
    '[guardrail] Falta el contexto `alertEmail`. Configúralo en cdk.json o pasa ' +
      '`--context alertEmail=tu@correo.com`. Es el destinatario de la alerta de ' +
      'presupuesto de USD 1.00 (docs/DEPLOYMENT.md §5).',
  );
}
const dashboardOrigin = (app.node.tryGetContext('dashboardOrigin') as string) ?? '*';
const geminiApiKeyParameter =
  (app.node.tryGetContext('geminiApiKeyParameter') as string) ?? '/free-lunch/gemini/api-key';
const marketApiBaseUrl =
  (app.node.tryGetContext('marketApiBaseUrl') as string) ?? 'https://recruitment.alegra.com/api/farmers-market';

/**
 * Guardrail de costo: con `--context eventSourcesEnabled=false` los 4 event sources
 * quedan creados pero apagados. Un despliegue ocioso con las colas encendidas gasta
 * ~2,6 M de ReceiveMessage al mes (long-polling de Lambda) contra 1 M del Always Free:
 * ~USD 0.80/mes sin un solo pedido. Apagarlos entre demos deja la factura en USD 0.00.
 */
const eventSourcesEnabled = app.node.tryGetContext('eventSourcesEnabled') !== 'false';

/**
 * Las cuentas AWS nuevas tienen un tope de 10 ejecuciones concurrentes en TODA la
 * cuenta, y Lambda exige dejar 10 sin reservar: con ese tope no se puede reservar nada.
 * `scripts/deploy.sh` detecta el límite real y pasa `reserveConcurrency=false` cuando
 * no cabe. Se puede subir pidiendo un aumento de cuota a AWS, que es gratuito.
 */
const reserveConcurrency = app.node.tryGetContext('reserveConcurrency') !== 'false';

/** Timeout común de los consumidores. Define la visibilidad de las colas (6x). */
const consumerTimeout = Duration.seconds(30);

const messaging = new MessagingStack(app, `${APP_PREFIX}-messaging`, {
  env,
  description: 'SNS FIFO + 4 colas SQS FIFO con DLQ (ADR-0002)',
  consumerTimeout,
});

const data = new DataStack(app, `${APP_PREFIX}-data`, {
  env,
  description: '5 tablas DynamoDB on-demand, TTL de idempotencia y semilla (ADR-0004)',
});

const services = new ServicesStack(app, `${APP_PREFIX}-services`, {
  env,
  description: '5 Lambdas Node.js 22 fuera de VPC, IAM de mínimo privilegio y Function URLs',
  data,
  messaging,
  dashboardOrigin,
  geminiApiKeyParameter,
  marketApiBaseUrl,
  consumerTimeout,
  eventSourcesEnabled,
  reserveConcurrency,
});

new ObservabilityStack(app, `${APP_PREFIX}-observability`, {
  env,
  description: 'Alarmas de DLQ, budget de USD 1 y retención de logs de 7 días',
  deadLetterQueues: messaging.deadLetterQueues,
  functions: services.namedFunctions,
  alertEmail,
});

Tags.of(app).add('project', 'free-lunch-restaurant-system');
Tags.of(app).add('managed-by', 'aws-cdk');
Tags.of(app).add('cost-center', 'free-tier-demo');

/**
 * Guardrail ejecutable: ninguna Lambda puede llevar `VpcConfig`.
 *
 * Es el error de costo más frecuente en serverless. Una Lambda en subred privada que
 * necesita salir a internet (la API de la plaza) obliga a un NAT Gateway de ~USD 32/mes,
 * que por sí solo rompe el objetivo de USD 0.00. Aquí falla el `synth`, no la factura.
 */
class NoLambdaInVpc implements IAspect {
  public visit(node: IConstruct): void {
    if (node instanceof CfnFunction && node.vpcConfig !== undefined) {
      throw new Error(
        `[guardrail] ${node.node.path} tiene VpcConfig. Las Lambdas de este proyecto van ` +
          'FUERA de VPC: una subred privada exigiría NAT Gateway (~USD 32/mes). ' +
          'Ver docs/DEPLOYMENT.md §2.',
      );
    }
  }
}

Aspects.of(app).add(new NoLambdaInVpc());

app.synth();
