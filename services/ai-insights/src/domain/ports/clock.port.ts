/** Puerto para que el tiempo sea determinista en tests (spec §2, nota 8). */
export interface Clock {
  now(): Date;
  nowIso(): string;
  epochMs(): number;
}
