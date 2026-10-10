import type { ChatRequest, ChatResponse } from '@restaurant/contracts';
import { AiUnavailableError, UnknownToolError } from '../domain/errors.js';
import { CHAT_SYSTEM_PROMPT } from '../domain/prompts.js';
import type {
  LlmMessage,
  LlmProvider,
  LlmToolCall,
  LlmToolResult,
} from '../domain/ports/llm-provider.port.js';
import type { ToolRegistry } from '../domain/ports/tool-registry.port.js';

/** Tope de rondas de function calling antes de forzar una respuesta en texto. */
const DEFAULT_MAX_TOOL_ROUNDS = 3;
/** Tope de herramientas ejecutadas por ronda: acota costo y latencia. */
const MAX_CALLS_PER_ROUND = 5;

const FALLBACK_REPLY = 'No tengo ese dato.';

export interface AnswerQuestionOptions {
  readonly maxOutputTokens: number;
  readonly maxToolRounds?: number;
}

/**
 * CRITERIO-4.3 y 4.5. El copiloto solo puede invocar las 5 herramientas de solo
 * lectura del catálogo cerrado; cualquier otro nombre se rechaza sin ejecutarse.
 */
export class AnswerQuestionUseCase {
  private readonly maxToolRounds: number;

  constructor(
    private readonly llm: LlmProvider,
    private readonly tools: ToolRegistry,
    private readonly options: AnswerQuestionOptions,
  ) {
    this.maxToolRounds = options.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  }

  async execute(request: ChatRequest): Promise<ChatResponse> {
    const messages: LlmMessage[] = [
      ...request.history.map((turn): LlmMessage => ({ role: turn.role, text: turn.text })),
      { role: 'user', text: request.message },
    ];
    const toolsUsed = new Set<string>();

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      const result = await this.llm.generate({
        systemInstruction: CHAT_SYSTEM_PROMPT,
        messages,
        tools: this.tools.definitions(),
        maxOutputTokens: this.options.maxOutputTokens,
        temperature: 0.3,
      });

      if (result.kind === 'text') {
        return { reply: normalizeReply(result.text), toolsUsed: [...toolsUsed] };
      }

      const calls = result.calls.slice(0, MAX_CALLS_PER_ROUND);
      const results = await this.runTools(calls, toolsUsed);
      messages.push({ role: 'model-tool-calls', calls });
      messages.push({ role: 'tool-results', results });
    }

    // Se agotaron las rondas: se fuerza una respuesta en texto, ya sin herramientas.
    const closing = await this.llm.generate({
      systemInstruction: CHAT_SYSTEM_PROMPT,
      messages,
      maxOutputTokens: this.options.maxOutputTokens,
      temperature: 0.3,
    });

    if (closing.kind !== 'text') throw new AiUnavailableError('INVALID_MODEL_OUTPUT');
    return { reply: normalizeReply(closing.text), toolsUsed: [...toolsUsed] };
  }

  private async runTools(
    calls: readonly LlmToolCall[],
    toolsUsed: Set<string>,
  ): Promise<LlmToolResult[]> {
    const results: LlmToolResult[] = [];

    for (const call of calls) {
      results.push(await this.runTool(call, toolsUsed));
    }
    return results;
  }

  private async runTool(call: LlmToolCall, toolsUsed: Set<string>): Promise<LlmToolResult> {
    try {
      const output = await this.tools.execute(call);
      toolsUsed.add(call.name);
      return { id: call.id, name: call.name, output };
    } catch (error) {
      if (error instanceof UnknownToolError) {
        return {
          id: call.id,
          name: call.name,
          output: {
            error:
              'Esa herramienta no existe. Solo puedes consultar: getInventory, getOrdersSummary, ' +
              'getPurchaseHistory, getRecipes y getDishStatus.',
          },
        };
      }
      // Fallo de lectura de datos: el modelo debe decir que no tiene el dato, no inventarlo.
      return {
        id: call.id,
        name: call.name,
        output: { error: 'No se pudo leer ese dato en este momento.' },
      };
    }
  }
}

function normalizeReply(text: string): string {
  const trimmed = text.trim();
  return trimmed.length === 0 ? FALLBACK_REPLY : trimmed;
}
