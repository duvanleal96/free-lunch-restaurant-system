/**
 * Puerto de reencolado con retardo.
 *
 * Las colas FIFO de SQS no admiten `DelaySeconds` por mensaje: el backoff se consigue
 * extendiendo el *visibility timeout* del mensaje recibido y devolviéndolo como fallo
 * parcial del lote. Así el mensaje vuelve a la cola, no a la DLQ (CRITERIO-2.4).
 */
export interface RetryScheduler {
  scheduleRetry(receiptHandle: string, delaySeconds: number): Promise<void>;
}
