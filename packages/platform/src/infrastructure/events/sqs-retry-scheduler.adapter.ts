import { ChangeMessageVisibilityCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { RetryScheduler } from '../../domain/retry-scheduler.port.js';

/**
 * Backoff real sobre una cola FIFO: SQS FIFO no admite `DelaySeconds` por mensaje,
 * así que el retardo se consigue ampliando el visibility timeout del mensaje recibido.
 */
export class SqsVisibilityRetryScheduler implements RetryScheduler {
  public constructor(
    private readonly sqs: SQSClient,
    private readonly queueUrl: string,
  ) {}

  public async scheduleRetry(receiptHandle: string, delaySeconds: number): Promise<void> {
    await this.sqs.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: this.queueUrl,
        ReceiptHandle: receiptHandle,
        VisibilityTimeout: delaySeconds,
      }),
    );
  }
}

/** Adaptador de test: registra los reintentos programados sin tocar la red. */
export class InMemoryRetryScheduler implements RetryScheduler {
  public readonly scheduled: Array<{ receiptHandle: string; delaySeconds: number }> = [];

  public async scheduleRetry(receiptHandle: string, delaySeconds: number): Promise<void> {
    this.scheduled.push({ receiptHandle, delaySeconds });
  }
}
