import type {
  LlmProvider,
  LlmRequest,
  LlmResult,
} from '../../domain/ports/llm-provider.port.js';

/**
 * Proveedor determinista para tests y para el modo demo sin API key.
 * La prosa de un LLM no es testeable; lo que sí se testea es que los datos
 * inyectados al prompt sean correctos (ADR-0007, guardrail de tests).
 */
export class StubLlmProvider implements LlmProvider {
  /** Peticiones recibidas, en orden. Permite afirmar sobre el prompt. */
  readonly requests: LlmRequest[] = [];

  constructor(private readonly results: readonly LlmResult[] = []) {}

  generate(request: LlmRequest): Promise<LlmResult> {
    this.requests.push(request);

    const scripted = this.results[this.requests.length - 1];
    if (scripted !== undefined) return Promise.resolve(scripted);

    if (request.responseSchema !== undefined) {
      return Promise.resolve({
        kind: 'text',
        text: JSON.stringify({
          summary: 'Resumen de prueba generado sin modelo.',
          recommendations: ['Revisar el inventario.'],
        }),
      });
    }
    return Promise.resolve({ kind: 'text', text: 'Respuesta de prueba generada sin modelo.' });
  }

  get lastRequest(): LlmRequest | undefined {
    return this.requests.at(-1);
  }
}
