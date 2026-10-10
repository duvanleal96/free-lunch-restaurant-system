export type LogFields = Readonly<Record<string, unknown>>;

/** Logger estructurado JSON con `correlationId` / `causationId` propagados. */
export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  /** Deriva un logger con contexto adicional fijo. */
  child(fields: LogFields): Logger;
}
