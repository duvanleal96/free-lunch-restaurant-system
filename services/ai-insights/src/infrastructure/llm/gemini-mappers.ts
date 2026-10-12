import { Type } from '@google/genai';
import type { Content, FunctionDeclaration, Part, Schema } from '@google/genai';
import type { LlmMessage, LlmSchema } from '../../domain/ports/llm-provider.port.js';
import type { ToolDefinition } from '../../domain/tool-catalog.js';

/** Traduce el modelo de conversación del dominio al formato de Gemini. */
export function toContents(messages: readonly LlmMessage[]): Content[] {
  return messages.map((message): Content => {
    switch (message.role) {
      case 'user':
        return { role: 'user', parts: [{ text: message.text }] };
      case 'model':
        return { role: 'model', parts: [{ text: message.text }] };
      case 'model-tool-calls':
        return {
          role: 'model',
          // La firma vuelve tal cual: Gemini 3.x la exige para que el tool-calling
          // funcione. Es opaca, no se inspecciona ni se transforma.
          parts: message.calls.map((call): Part => {
            const part: Part = { functionCall: { name: call.name, args: { ...call.args } } };
            if (call.signature !== undefined) {
              (part as { thoughtSignature?: string }).thoughtSignature = call.signature;
            }
            return part;
          }),
        };
      case 'tool-results':
        return {
          role: 'user',
          parts: message.results.map((result): Part => ({
            functionResponse: {
              name: result.name,
              response: { output: result.output },
            },
          })),
        };
    }
  });
}

/** Las 5 herramientas de solo lectura, como declaraciones de función de Gemini. */
export function toFunctionDeclarations(
  tools: readonly ToolDefinition[],
): FunctionDeclaration[] {
  return tools.map((tool): FunctionDeclaration => {
    const properties: Record<string, Schema> = {};
    for (const parameter of tool.parameters) {
      properties[parameter.name] =
        parameter.allowedValues === undefined
          ? { type: Type.STRING, description: parameter.description }
          : {
              type: Type.STRING,
              description: parameter.description,
              enum: [...parameter.allowedValues],
            };
    }

    return {
      name: tool.name,
      description: tool.description,
      // Todos los parámetros son opcionales: `required` queda vacío a propósito.
      parameters: { type: Type.OBJECT, properties, required: [] },
    };
  });
}

/** Esquema de salida estructurada del briefing. */
export function toGeminiSchema(schema: LlmSchema): Schema {
  switch (schema.type) {
    case 'string':
      return withDescription({ type: Type.STRING }, schema.description);
    case 'array':
      return withDescription(
        { type: Type.ARRAY, items: toGeminiSchema(schema.items) },
        schema.description,
      );
    case 'object': {
      const properties: Record<string, Schema> = {};
      for (const [key, value] of Object.entries(schema.properties)) {
        properties[key] = toGeminiSchema(value);
      }
      return withDescription(
        { type: Type.OBJECT, properties, required: [...schema.required] },
        schema.description,
      );
    }
  }
}

function withDescription(schema: Schema, description: string | undefined): Schema {
  return description === undefined ? schema : { ...schema, description };
}
