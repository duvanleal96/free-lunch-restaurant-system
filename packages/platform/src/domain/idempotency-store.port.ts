/** Resultado de reclamar una clave de idempotencia. */
export interface IdempotencyClaim {
  /** `true` ⇒ es la primera vez: hay que ejecutar el efecto. */
  readonly claimed: boolean;
  /** Valor guardado por quien reclamó la clave primero (p. ej. el `orderId` creado). */
  readonly value: string | undefined;
}

/**
 * Puerto de idempotencia (RN-13).
 *
 * El contrato es deliberado: se reclama la clave **antes** de ejecutar el efecto
 * (`ConditionExpression: attribute_not_exists(pk)`), y si el efecto falla se libera
 * para que el reintento de SQS pueda volver a ejecutarlo.
 */
export interface IdempotencyStore {
  claim(key: string, value?: string): Promise<IdempotencyClaim>;
  release(key: string): Promise<void>;
}
