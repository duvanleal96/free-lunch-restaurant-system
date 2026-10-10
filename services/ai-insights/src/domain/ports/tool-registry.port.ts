import type { ToolDefinition } from '../tool-catalog.js';
import type { LlmToolCall } from './llm-provider.port.js';

/** Ejecuta únicamente herramientas del catálogo cerrado de solo lectura. */
export interface ToolRegistry {
  definitions(): readonly ToolDefinition[];
  /** Lanza `UnknownToolError` si el nombre no pertenece al catálogo. */
  execute(call: LlmToolCall): Promise<unknown>;
}
