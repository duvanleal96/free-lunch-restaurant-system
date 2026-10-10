import type { ToolDefinition } from '../tool-catalog.js';

export interface LlmToolCall {
  readonly id?: string | undefined;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface LlmToolResult {
  readonly id?: string | undefined;
  readonly name: string;
  readonly output: unknown;
}

/** Mensaje de la conversación, agnóstico del proveedor. */
export type LlmMessage =
  | { readonly role: 'user'; readonly text: string }
  | { readonly role: 'model'; readonly text: string }
  | { readonly role: 'model-tool-calls'; readonly calls: readonly LlmToolCall[] }
  | { readonly role: 'tool-results'; readonly results: readonly LlmToolResult[] };

/** Subconjunto de JSON Schema suficiente para la salida estructurada del briefing. */
export type LlmSchema =
  | { readonly type: 'string'; readonly description?: string }
  | { readonly type: 'array'; readonly description?: string; readonly items: LlmSchema }
  | {
      readonly type: 'object';
      readonly description?: string;
      readonly properties: Readonly<Record<string, LlmSchema>>;
      readonly required: readonly string[];
    };

export interface LlmRequest {
  readonly systemInstruction: string;
  readonly messages: readonly LlmMessage[];
  /** Herramientas disponibles. Mutuamente excluyente con `responseSchema`. */
  readonly tools?: readonly ToolDefinition[] | undefined;
  readonly responseSchema?: LlmSchema | undefined;
  readonly maxOutputTokens: number;
  readonly temperature: number;
}

export type LlmResult =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'tool-calls'; readonly calls: readonly LlmToolCall[] };

/**
 * Puerto del modelo. El dominio y la aplicación jamás importan `@google/genai`:
 * cambiar a OpenAI o Bedrock es escribir un adaptador nuevo (ADR-0007).
 * Toda falla del proveedor debe mapearse a `AiUnavailableError`.
 */
export interface LlmProvider {
  generate(request: LlmRequest): Promise<LlmResult>;
}
