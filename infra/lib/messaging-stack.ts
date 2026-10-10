import { Duration, Stack, StackProps, CfnOutput } from 'aws-cdk-lib';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';
import { APP_PREFIX, DLQ_MAX_RECEIVE_COUNT, QUEUE_SPECS, QueueKey, TOPIC_NAME } from './config';

export interface MessagingStackProps extends StackProps {
  /**
   * Timeout de las Lambdas consumidoras. La visibilidad de la cola debe ser >= 6x
   * (recomendación de AWS para event sources de SQS).
   */
  readonly consumerTimeout: Duration;
}

export interface QueuePair {
  readonly queue: sqs.Queue;
  readonly dlq: sqs.Queue;
}

/**
 * Bus de eventos (ADR-0002): un topic SNS FIFO de fan-out + 4 colas SQS FIFO,
 * una por servicio consumidor, cada una con su DLQ (`maxReceiveCount: 3`).
 *
 * Servicios PROHIBIDOS deliberadamente ausentes: Amazon MSK (~USD 150/mes),
 * API Gateway WebSocket, EventBridge con bus custom + reglas cruzadas.
 */
export class MessagingStack extends Stack {
  public readonly topic: sns.Topic;
  public readonly queues: Record<QueueKey, QueuePair>;

  constructor(scope: Construct, id: string, props: MessagingStackProps) {
    super(scope, id, props);

    // Topic FIFO: fan-out con orden por MessageGroupId.
    // contentBasedDeduplication = false -> el puerto EventBus envía siempre un
    // MessageDeduplicationId explícito (el eventId), que es más preciso que hashear el cuerpo.
    this.topic = new sns.Topic(this, 'RestaurantEvents', {
      topicName: TOPIC_NAME,
      displayName: 'Free Lunch — bus de eventos de dominio',
      fifo: true,
      contentBasedDeduplication: false,
    });

    const pairs: Partial<Record<QueueKey, QueuePair>> = {};

    for (const spec of QUEUE_SPECS) {
      const base = spec.name.replace(/\.fifo$/, '');
      const pascal = base.split('-').map((p) => p[0]!.toUpperCase() + p.slice(1)).join('');

      // DLQ: también FIFO (SQS lo exige para colas FIFO).
      const dlq = new sqs.Queue(this, `${pascal}Dlq`, {
        queueName: `${APP_PREFIX}-${base}-dlq.fifo`,
        fifo: true,
        contentBasedDeduplication: false,
        retentionPeriod: Duration.days(14),
        enforceSSL: true,
      });

      const queue = new sqs.Queue(this, pascal, {
        queueName: `${APP_PREFIX}-${base}.fifo`,
        fifo: true,
        contentBasedDeduplication: false,
        // >= 6x el timeout del consumidor: evita reentregas por procesamiento en curso.
        visibilityTimeout: Duration.seconds(props.consumerTimeout.toSeconds() * 6),
        retentionPeriod: Duration.days(4),
        enforceSSL: true,
        deadLetterQueue: { queue: dlq, maxReceiveCount: DLQ_MAX_RECEIVE_COUNT },
      });

      // Suscripción con filtro por tipo de evento: la cola de `market` jamás ve
      // un DishDelivered, y la de `orders` jamás ve un IngredientsShortage.
      // rawMessageDelivery: el consumidor recibe el EventEnvelope tal cual, sin el sobre de SNS.
      this.topic.addSubscription(
        new subs.SqsSubscription(queue, {
          rawMessageDelivery: true,
          filterPolicy: {
            eventType: sns.SubscriptionFilter.stringFilter({
              allowlist: [...spec.eventTypes],
            }),
          },
        }),
      );

      pairs[spec.key] = { queue, dlq };

      new CfnOutput(this, `${pascal}QueueUrl`, {
        value: queue.queueUrl,
        description: `${spec.consumer} — MessageGroupId: ${spec.messageGroupId}. ${spec.rationale}`,
      });
    }

    this.queues = pairs as Record<QueueKey, QueuePair>;

    new CfnOutput(this, 'EventsTopicArn', {
      value: this.topic.topicArn,
      description: 'Topic SNS FIFO al que publican los 5 servicios',
      exportName: `${APP_PREFIX}-events-topic-arn`,
    });
  }

  /** Todas las DLQs, para que `observability-stack` les ponga alarma de profundidad. */
  public get deadLetterQueues(): sqs.Queue[] {
    return QUEUE_SPECS.map((s) => this.queues[s.key].dlq);
  }
}
