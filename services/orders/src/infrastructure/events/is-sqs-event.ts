import type { SQSEvent } from 'aws-lambda';

/** Distingue una invocación por cola de una petición HTTP mirando el evento nativo. */
export const isSqsEvent = (event: unknown): event is SQSEvent => {
  if (typeof event !== 'object' || event === null) return false;
  const records = (event as { Records?: unknown }).Records;
  return (
    Array.isArray(records) &&
    records.length > 0 &&
    records.every(
      (record) => (record as { eventSource?: string } | null)?.eventSource === 'aws:sqs',
    )
  );
};
