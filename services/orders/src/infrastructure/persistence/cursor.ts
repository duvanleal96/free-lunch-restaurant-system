export type DynamoKey = Record<string, unknown>;

/** Cursor opaco para el cliente: la forma de la clave de DynamoDB nunca sale de aquí. */
export const encodeCursor = (keys: Record<string, DynamoKey | undefined>): string | null => {
  const entries = Object.entries(keys).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return null;
  return Buffer.from(JSON.stringify(Object.fromEntries(entries)), 'utf8').toString('base64url');
};

export const decodeCursor = (cursor: string | null): Record<string, DynamoKey | undefined> => {
  if (!cursor) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) return {};
    return parsed as Record<string, DynamoKey | undefined>;
  } catch {
    return {};
  }
};
