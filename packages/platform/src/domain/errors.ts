/**
 * Error base de dominio. Toda excepción de negocio extiende de aquí:
 * nunca `throw new Error('string')` (regla de `.claude/rules/backend.md`).
 */
export abstract class DomainError extends Error {
  public abstract readonly code: string;

  public readonly details: Readonly<Record<string, unknown>> | undefined;

  protected constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message);
    this.name = this.constructor.name;
    this.details = details;
  }
}

/** El payload de un evento no cumple su contrato Zod: mensaje envenenado, va a DLQ. */
export class InvalidEventError extends DomainError {
  public readonly code = 'INVALID_EVENT';

  public constructor(eventType: string, reason: string) {
    super(`Evento ${eventType} inválido: ${reason}`, { eventType, reason });
  }
}

/** Fallo transitorio de un servicio externo: se reintenta, abre el circuit breaker. */
export class UpstreamUnavailableError extends DomainError {
  public readonly code = 'UPSTREAM_UNAVAILABLE';

  public constructor(message: string, details?: Readonly<Record<string, unknown>>) {
    super(message, details);
  }
}

export const isDomainError = (error: unknown): error is DomainError =>
  error instanceof DomainError;
