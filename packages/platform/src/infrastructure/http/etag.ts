import { createHash } from 'node:crypto';

/** ETag débil derivado del contenido: permite `304` sin almacenar versiones. */
export const weakEtag = (payload: unknown): string =>
  `W/"${createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32)}"`;

export const etagMatches = (ifNoneMatch: string | undefined, etag: string): boolean => {
  if (!ifNoneMatch) return false;
  return ifNoneMatch
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === etag || value === '*');
};
