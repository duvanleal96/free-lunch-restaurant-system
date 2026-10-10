/**
 * Errores de dominio del servicio de IA.
 * Regla: nunca `throw new Error('string')` (backend.md).
 */
export abstract class DomainError extends Error {
  readonly code: string;

  protected constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options as ErrorOptions | undefined);
    this.code = code;
    this.name = new.target.name;
  }
}

/**
 * Motivos por los que la capacidad de IA no está disponible.
 * Todos degradan a `503 AI_UNAVAILABLE`; jamás a un 5xx crudo (CRITERIO-4.4).
 */
export const AI_UNAVAILABLE_REASONS = [
  'MISSING_API_KEY',
  'QUOTA_EXCEEDED',
  'TIMEOUT',
  'PROVIDER_ERROR',
  'DATA_UNAVAILABLE',
  'INVALID_MODEL_OUTPUT',
  'MISCONFIGURED',
] as const;
export type AiUnavailableReason = (typeof AI_UNAVAILABLE_REASONS)[number];

/** Mensajes en español, comprensibles para el gerente (no técnico). */
const REASON_MESSAGE_ES: Readonly<Record<AiUnavailableReason, string>> = Object.freeze({
  MISSING_API_KEY: 'El asistente de IA no está configurado en este entorno.',
  QUOTA_EXCEEDED: 'El asistente de IA agotó su cuota por ahora. Intenta de nuevo en unos minutos.',
  TIMEOUT: 'El asistente de IA tardó demasiado en responder. Intenta de nuevo.',
  PROVIDER_ERROR: 'El asistente de IA no está disponible en este momento.',
  DATA_UNAVAILABLE: 'No pude leer los datos de la jornada para resumirlos.',
  INVALID_MODEL_OUTPUT: 'El asistente de IA devolvió una respuesta que no pude interpretar.',
  MISCONFIGURED: 'El asistente de IA no está configurado correctamente.',
});

export class AiUnavailableError extends DomainError {
  readonly reason: AiUnavailableReason;

  constructor(reason: AiUnavailableReason, options?: { cause?: unknown; message?: string }) {
    super('AI_UNAVAILABLE', options?.message ?? REASON_MESSAGE_ES[reason], options);
    this.reason = reason;
  }
}

export class InvalidRequestError extends DomainError {
  readonly details: readonly string[];

  constructor(message: string, details: readonly string[] = []) {
    super('INVALID_BODY', message);
    this.details = details;
  }
}

/** Se lanza si el modelo pide una herramienta fuera del conjunto cerrado (CRITERIO-4.5). */
export class UnknownToolError extends DomainError {
  readonly toolName: string;

  constructor(toolName: string) {
    super('UNKNOWN_TOOL', `La herramienta "${toolName}" no existe en el catálogo de solo lectura.`);
    this.toolName = toolName;
  }
}
