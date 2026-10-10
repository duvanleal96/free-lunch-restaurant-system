import { CfnOutput, Duration, Stack, StackProps } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { NamedFunction } from './services-stack';
import { Construct } from 'constructs';
import { APP_PREFIX, BUDGET_LIMIT_USD, LOG_RETENTION_DAYS } from './config';

export interface ObservabilityStackProps extends StackProps {
  readonly deadLetterQueues: sqs.Queue[];
  readonly functions: NamedFunction[];
  /** Correo que recibe la alerta de presupuesto y las alarmas. */
  readonly alertEmail: string;
}

/**
 * `observability-stack`: alarmas y, sobre todo, **guardrails de costo**.
 *
 * El requisito #1 del proyecto es USD 0.00 facturado. Un presupuesto que avisa en
 * USD 1.00 es la red de seguridad: si algo se dispara, la alerta llega antes que la
 * factura (docs/DEPLOYMENT.md §5).
 *
 * Todo lo que hay aquí es gratuito:
 * - AWS Budgets: los 2 primeros budgets no tienen cargo.
 * - Alarmas de CloudWatch: 10 alarmas estándar gratis al mes.
 * - SNS estándar: 1.000 notificaciones por email gratis al mes.
 */
export class ObservabilityStack extends Stack {
  public readonly alarmTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: ObservabilityStackProps) {
    super(scope, id, props);

    // Topic ESTÁNDAR (no FIFO): es el canal de alertas al operador, no un bus de dominio.
    this.alarmTopic = new sns.Topic(this, 'AlarmTopic', {
      topicName: `${APP_PREFIX}-alarms`,
      displayName: 'Free Lunch — alarmas operativas',
    });
    this.alarmTopic.addSubscription(new subs.EmailSubscription(props.alertEmail));

    const action = new cwActions.SnsAction(this.alarmTopic);

    // ------------------------------------------------- profundidad de las DLQ
    // Un mensaje en una DLQ significa que un evento se perdió tras 3 intentos:
    // RN-11 ("ningún pedido se pierde") deja de cumplirse. Umbral > 0, sin tolerancia.
    for (const dlq of props.deadLetterQueues) {
      const name = dlq.node.id;
      new cloudwatch.Alarm(this, `${name}DepthAlarm`, {
        alarmName: `${APP_PREFIX}-${name}-depth`,
        alarmDescription:
          `Hay mensajes en la DLQ ${dlq.queueName}. Un evento agotó sus 3 reintentos ` +
          '(maxReceiveCount) y el flujo de ese plato/pedido quedó detenido.',
        metric: dlq.metricApproximateNumberOfMessagesVisible({
          period: Duration.minutes(5),
          statistic: 'Maximum',
        }),
        threshold: 0,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(action);
    }

    // --------------------------------------------------- errores de Lambda
    // Alarma compuesta por servicio: errores > 5 en 5 min. Las excepciones de negocio
    // (ConditionalCheckFailed -> InsufficientStockError) NO cuentan como error de Lambda,
    // por eso un umbral bajo es significativo.
    const errorAlarms = props.functions.map(({ name, fn }) => {
      const alarm = new cloudwatch.Alarm(this, `${toPascal(name)}ErrorsAlarm`, {
        alarmName: `${APP_PREFIX}-${name}-errors`,
        alarmDescription: `Errores no controlados en ${fn.functionName}`,
        metric: fn.metricErrors({ period: Duration.minutes(5), statistic: 'Sum' }),
        threshold: 5,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
      alarm.addAlarmAction(action);
      return alarm;
    });

    // PRESUPUESTO DE ALARMAS: CloudWatch regala 10 métricas de alarma al mes y cada
    // una adicional cuesta USD 0.10. Son exactamente 10: 4 DLQ + 5 de errores + 1 de
    // facturación. Deliberadamente NO hay alarma de throttles por función: un throttle
    // significa que `reservedConcurrency` hizo su trabajo, se ve en el dashboard de
    // Lambda, y 5 alarmas más costarían USD 0.50/mes — la mitad del presupuesto entero.
    const alarmCount = props.deadLetterQueues.length + errorAlarms.length + 1;
    if (alarmCount > 10) {
      throw new Error(
        `[guardrail] ${alarmCount} alarmas de CloudWatch: el free tier cubre 10 y cada ` +
          'una extra cuesta USD 0.10/mes. Consolida antes de añadir más.',
      );
    }

    // --------------------------------------------- GUARDRAIL DE COSTO: budget
    // Alerta a USD 1.00 — real (80 %) y previsto (100 %). Se configura el día 1,
    // no al final: cuando llega la factura ya es tarde.
    new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: `${APP_PREFIX}-monthly-usd-1`,
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: BUDGET_LIMIT_USD, unit: 'USD' },
      },
      notificationsWithSubscribers: [
        {
          notification: {
            notificationType: 'ACTUAL',
            comparisonOperator: 'GREATER_THAN',
            threshold: 80,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
        {
          notification: {
            notificationType: 'FORECASTED',
            comparisonOperator: 'GREATER_THAN',
            threshold: 100,
            thresholdType: 'PERCENTAGE',
          },
          subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }],
        },
      ],
    });

    // Alarma de facturación en CloudWatch. La métrica AWS/Billing solo existe en
    // us-east-1, que es justamente la región del sistema.
    new cloudwatch.Alarm(this, 'EstimatedChargesAlarm', {
      alarmName: `${APP_PREFIX}-estimated-charges`,
      alarmDescription: `Cargos estimados del mes por encima de USD ${BUDGET_LIMIT_USD}`,
      metric: new cloudwatch.Metric({
        namespace: 'AWS/Billing',
        metricName: 'EstimatedCharges',
        dimensionsMap: { Currency: 'USD' },
        period: Duration.hours(6),
        statistic: 'Maximum',
      }),
      threshold: BUDGET_LIMIT_USD,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(action);

    new CfnOutput(this, 'AlarmTopicArn', { value: this.alarmTopic.topicArn });
    new CfnOutput(this, 'CostGuardrails', {
      value: [
        `budget=USD ${BUDGET_LIMIT_USD}`,
        `logRetentionDays=${LOG_RETENTION_DAYS}`,
        `dlqAlarms=${props.deadLetterQueues.length}`,
        `errorAlarms=${errorAlarms.length}`,
        `totalAlarms=${alarmCount}/10 (free tier)`,
        'vpc=none',
        'natGateway=none',
      ].join(' | '),
      description: 'Resumen de los guardrails activos',
    });
  }
}

/** `ai-insights` -> `AiInsights`: ids de construct estables y únicos. */
function toPascal(value: string): string {
  return value
    .split(/[-_]/)
    .map((part) => (part.length > 0 ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join('');
}
