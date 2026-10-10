/** Caché con TTL. El briefing se cachea 60 s (CRITERIO-4.1). */
export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T, ttlMs: number): void;
  clear(): void;
}
