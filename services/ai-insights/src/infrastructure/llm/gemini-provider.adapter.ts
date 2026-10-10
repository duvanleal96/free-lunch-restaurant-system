import { GoogleGenAI } from '@google/genai';
import type { GenerateContentConfig } from '@google/genai';
import { AiUnavailableError } from '../../domain/errors.js';
import type {
  LlmProvider,
  LlmRequest,
  LlmResult,
  LlmToolCall,
} from '../../domain/ports/llm-provider.port.js';
import { toContents, toFunctionDeclarations, toGeminiSchema } from './gemini-mappers.js';

export interface GeminiProviderOptions {
  readonly model: string;
  readonly timeoutMs: number;
  /** Resuelve la API key (SSM en producción). Se invoca perezosamente. */
  readonly apiKeyResolver: () => Promise<string>;
}

/**
 * Adaptador del puerto `LlmProvider` sobre `@google/genai`.
 * Toda falla —cuota agotada, timeout, red, API key ausente— se traduce a
 * `AiUnavailableError`, que el handler convierte en `503 AI_UNAVAILABLE`
 * limpio. Jamás escapa un 5xx crudo (CRITERIO-4.4).
 */
export class GeminiProvider implements LlmProvider {
  private client: GoogleGenAI | null = null;

  constructor(private readonly options: GeminiProviderOptions) {}

  async generate(request: LlmRequest): Promise<LlmResult> {
    const client = await this.getClient();

    try {
      const response = await withDeadline(
        client.models.generateContent({
          model: this.options.model,
          contents: toContents(request.messages),
          config: this.buildConfig(request),
        }),
        this.options.timeoutMs,
      );

      const calls = response.functionCalls ?? [];
      if (calls.length > 0) return { kind: 'tool-calls', calls: calls.map(toDomainToolCall) };

      return { kind: 'text', text: response.text ?? '' };
    } catch (error) {
      throw toAiUnavailableError(error);
    }
  }

  private buildConfig(request: LlmRequest): GenerateContentConfig {
    const config: GenerateContentConfig = {
      systemInstruction: request.systemInstruction,
      temperature: request.temperature,
      maxOutputTokens: request.maxOutputTokens,
      candidateCount: 1,
      abortSignal: AbortSignal.timeout(this.options.timeoutMs),
      httpOptions: { timeout: this.options.timeoutMs },
    };

    if (request.responseSchema !== undefined) {
      config.responseMimeType = 'application/json';
      config.responseSchema = toGeminiSchema(request.responseSchema);
    }

    if (request.tools !== undefined && request.tools.length > 0) {
      config.tools = [{ functionDeclarations: toFunctionDeclarations(request.tools) }];
    }

    return config;
  }

  private async getClient(): Promise<GoogleGenAI> {
    if (this.client !== null) return this.client;

    let apiKey: string;
    try {
      apiKey = await this.options.apiKeyResolver();
    } catch (cause) {
      throw new AiUnavailableError('MISSING_API_KEY', { cause });
    }

    if (apiKey.trim() === '') throw new AiUnavailableError('MISSING_API_KEY');

    this.client = new GoogleGenAI({ apiKey });
    return this.client;
  }
}

function toDomainToolCall(call: { name?: string; args?: Record<string, unknown>; id?: string }): LlmToolCall {
  return { id: call.id, name: call.name ?? '', args: call.args ?? {} };
}

/** Garantiza el tope de latencia aunque el SDK ignorara su propio timeout. */
async function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new AiUnavailableError('TIMEOUT')), timeoutMs);
  });

  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

const QUOTA_HINTS = ['resource_exhausted', 'quota', 'rate limit', 'too many requests'];
const TIMEOUT_HINTS = ['timeout', 'timed out', 'aborted', 'abort'];

export function toAiUnavailableError(error: unknown): AiUnavailableError {
  if (error instanceof AiUnavailableError) return error;

  const status = readStatus(error);
  const message = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  const normalized = message.toLowerCase();

  if (status === 429 || QUOTA_HINTS.some((hint) => normalized.includes(hint))) {
    return new AiUnavailableError('QUOTA_EXCEEDED', { cause: error });
  }
  if (TIMEOUT_HINTS.some((hint) => normalized.includes(hint))) {
    return new AiUnavailableError('TIMEOUT', { cause: error });
  }
  if (status === 401 || status === 403) {
    return new AiUnavailableError('MISSING_API_KEY', { cause: error });
  }
  return new AiUnavailableError('PROVIDER_ERROR', { cause: error });
}

function readStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}
