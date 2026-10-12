#!/usr/bin/env node
/**
 * Poller de DESARROLLO: el equivalente local de los *event source mappings* de AWS.
 *
 * POR QUÉ EXISTE
 * En AWS es Lambda quien sondea SQS e invoca al consumer. En `docker compose` los
 * servicios corren con el emulador de Lambda, que SOLO responde a invocaciones
 * explícitas: sin este proceso los eventos se acumulan en las colas y la saga nunca
 * avanza. Los pedidos se aceptan, pero ningún plato se prepara.
 *
 * Replica lo esencial del comportamiento de AWS:
 *   · long polling de 20 s
 *   · lotes de hasta 10 mensajes
 *   · `batchItemFailures` parcial: solo se borran los mensajes que el handler confirmó
 *   · un mensaje en vuelo por `MessageGroupId`, que es lo que da el single-flight FIFO
 */
import { SQSClient, ReceiveMessageCommand, DeleteMessageBatchCommand } from '@aws-sdk/client-sqs';

const ENDPOINT = process.env.AWS_ENDPOINT_URL ?? 'http://localstack:4566';
const INVOKE_PATH = '/2015-03-31/functions/function/invocations';

/** Cada cola alimenta al microservicio que la consume (ver infra/lib/config.ts). */
const ROUTES = [
  { queue: 'free-lunch-dish-lifecycle.fifo', target: 'http://kitchen:8080' },
  { queue: 'free-lunch-ingredient-reservation.fifo', target: 'http://warehouse:8080' },
  { queue: 'free-lunch-ingredient-purchase.fifo', target: 'http://market:8080' },
  { queue: 'free-lunch-order-progress.fifo', target: 'http://orders:8080' },
];

const sqs = new SQSClient({
  endpoint: ENDPOINT,
  region: process.env.AWS_REGION ?? 'us-east-1',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
});

const queueUrl = (name) => `${ENDPOINT}/000000000000/${name}`;

/** Traduce los mensajes de SQS al `SQSEvent` que el handler espera. */
const toSqsEvent = (messages, queue) => ({
  Records: messages.map((m) => ({
    messageId: m.MessageId,
    receiptHandle: m.ReceiptHandle,
    body: m.Body,
    attributes: m.Attributes ?? {},
    messageAttributes: m.MessageAttributes ?? {},
    md5OfBody: m.MD5OfBody ?? '',
    eventSource: 'aws:sqs',
    eventSourceARN: `arn:aws:sqs:us-east-1:000000000000:${queue}`,
    awsRegion: process.env.AWS_REGION ?? 'us-east-1',
  })),
});

const pump = async ({ queue, target }) => {
  const url = queueUrl(queue);
  for (;;) {
    try {
      const received = await sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: url,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 20,
          AttributeNames: ['All'],
          MessageAttributeNames: ['All'],
        }),
      );
      const messages = received.Messages ?? [];
      if (messages.length === 0) continue;

      const response = await fetch(target + INVOKE_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(toSqsEvent(messages, queue)),
        signal: AbortSignal.timeout(60_000),
      });
      const result = await response.json();

      if (result?.errorType) {
        console.error(`[${queue}] el handler falló: ${result.errorMessage}`);
        continue; // sin borrar: SQS reentrega, igual que en AWS
      }

      // Fallo parcial del lote: solo se borra lo que el handler confirmó.
      const failed = new Set((result?.batchItemFailures ?? []).map((f) => f.itemIdentifier));
      const toDelete = messages.filter((m) => !failed.has(m.MessageId));
      if (toDelete.length > 0) {
        await sqs.send(
          new DeleteMessageBatchCommand({
            QueueUrl: url,
            Entries: toDelete.map((m) => ({ Id: m.MessageId, ReceiptHandle: m.ReceiptHandle })),
          }),
        );
      }
      console.log(
        `[${queue}] ${messages.length} recibidos · ${toDelete.length} confirmados · ${failed.size} devueltos`,
      );
    } catch (error) {
      console.error(`[${queue}] ${error instanceof Error ? error.message : String(error)}`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
};

console.log(`[local-poller] sondeando ${ROUTES.length} colas en ${ENDPOINT}`);
await Promise.all(ROUTES.map(pump));
