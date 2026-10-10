import type {
  IdempotencyClaim,
  IdempotencyStore,
} from '../../domain/idempotency-store.port.js';

/** Adaptador de test del puerto `IdempotencyStore` (ADR-0003). */
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, string | undefined>();

  public async claim(key: string, value?: string): Promise<IdempotencyClaim> {
    if (this.entries.has(key)) {
      return { claimed: false, value: this.entries.get(key) };
    }
    this.entries.set(key, value);
    return { claimed: true, value };
  }

  public async release(key: string): Promise<void> {
    this.entries.delete(key);
  }

  public get size(): number {
    return this.entries.size;
  }
}
