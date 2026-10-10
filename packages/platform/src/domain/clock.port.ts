/**
 * Puerto de tiempo. Existe para que los tests sean deterministas (ADR-0003):
 * ningún caso de uso llama a `Date.now()` directamente.
 */
export interface Clock {
  now(): Date;
  /** ISO-8601 UTC — formato canónico de todo timestamp del sistema. */
  nowIso(): string;
  epochSeconds(): number;
}
