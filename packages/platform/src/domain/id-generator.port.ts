/** Puerto de generación de identificadores (UUID v7, ordenables por tiempo). */
export interface IdGenerator {
  next(): string;
}
