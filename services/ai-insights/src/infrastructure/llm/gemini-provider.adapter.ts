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

  /**
   * No todos los modelos aceptan `thinkingConfig`. `gemini-3.5-flash-lite` responde
   * 400 INVALID_ARGUMENT, mientras que `gemini-3.5-flash` lo necesita para no agotar
   * el presupuesto razonando. En vez de mantener una lista de modelos que envejecería
   * mal, el adaptador lo aprende del primer rechazo y no vuelve a enviarlo.
   */
  private thinkingConfigSupported = true;

  constructor(private readonly options: GeminiProviderOptions) {}

  async generate(request: LlmRequest): Promise<LlmResult> {
    const client = await this.getClient();

    // Gemini devuelve 503 UNAVAILABLE ("high demand… usually temporary") y 504
    // DEADLINE_EXCEEDED con bastante frecuencia. Son fallos TRANSITORIOS: el propio
    // mensaje de Google pide reintentar. Sin reintento, un pico momentáneo del
    // proveedor dejaba al gerente sin asistente durante toda la jornada.
    //
    // Mismo criterio que con la plaza de mercado: reintentar lo transitorio, no lo
    // definitivo. Una clave inválida o un modelo inexistente fallan al primer intento.
    let lastError: unknown;
    for (let attempt = 1; attempt <= GEMINI_ATTEMPTS; attempt += 1) {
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
        if (calls.length > 0) {
          // El SDK expone la firma en la `part`, no dentro de `functionCall`.
          const parts = response.candidates?.[0]?.content?.parts ?? [];
          const signatures = parts
            .filter((part) => part.functionCall !== undefined)
            .map((part) => (part as { thoughtSignature?: string }).thoughtSignature);
          return {
            kind: 'tool-calls',
            calls: calls.map((call, index) =>
              toDomainToolCall({ ...call, thoughtSignature: signatures[index] }),
            ),
          };
        }

        return { kind: 'text', text: response.text ?? '' };
      } catch (error) {
        lastError = error;

        // El modelo rechaza `thinkingConfig`: se aprende y se reintenta YA, sin gastar
        // uno de los intentos ni esperar backoff. No es un fallo transitorio, es una
        // incompatibilidad que solo se descubre probando.
        if (this.thinkingConfigSupported && isInvalidArgument(error)) {
          this.thinkingConfigSupported = false;
          attempt -= 1;
          continue;
        }

        const translated = toAiUnavailableError(error);
        if (!TRANSIENT_AI_REASONS.has(translated.reason) || attempt === GEMINI_ATTEMPTS) {
          throw translated;
        }
        // Backoff exponencial con jitter, acotado: el gerente está esperando.
        const delay = GEMINI_RETRY_BASE_MS * 2 ** (attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delay + Math.random() * delay));
      }
    }
    throw toAiUnavailableError(lastError);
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

    const usesTools = request.tools !== undefined && request.tools.length > 0;

    // Razonamiento interno: apagado para el briefing, encendido para el copiloto.
    //
    // Los modelos Gemini 3.x gastan `maxOutputTokens` pensando ANTES de responder. Con
    // el prompt completo de la jornada agotaban el presupuesto razonando y devolvían
    // `null`; el briefing fallaba con INVALID_MODEL_OUTPUT.
    //
    // En el briefing no hay NADA que razonar y apagarlo es coherente con el ADR-0007:
    // el sistema calcula y el modelo solo narra. Las cifras llegan ya resueltas —la
    // criticidad del cuello de botella es una división hecha en `bottleneck.ts`—, así
    // que pensar sería gastar latencia en trabajo ya hecho. Protege además el SLA de
    // 10 s de CRITERIO-4.1.
    //
    // El copiloto es lo contrario: con function calling, Gemini 3.x EXIGE las firmas de
    // razonamiento («Function call is missing a thought_signature»), porque decidir qué
    // herramienta invocar sí es razonar. Apagarlo ahí devuelve 400.
    if (!usesTools && this.thinkingConfigSupported) {
      config.thinkingConfig = { thinkingBudget: 0 };
    }

    if (usesTools) {
      config.tools = [{ functionDeclarations: toFunctionDeclarations(request.tools!) }];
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

function toDomainToolCall(call: {
  name?: string;
  args?: Record<string, unknown>;
  id?: string;
  thoughtSignature?: string | undefined;
}): LlmToolCall {
  return {
    id: call.id,
    name: call.name ?? '',
    args: call.args ?? {},
    signature: call.thoughtSignature,
  };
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

/**
 * Intentos totales contra Gemini, incluido el primero.
 *
 * DOS, no tres, y el número sale de una resta: Gemini no acepta deadlines menores a
 * 10 s ("Minimum allowed deadline is 10s") y la Lambda muere a los 25. Con 3 intentos
 * el peor caso eran 31.2 s: la función moría de timeout antes de poder degradar con
 * elegancia, y el gerente veía el asistente colgado. Con 2 son 20.4 s y siempre queda
 * margen para responder 503 AI_UNAVAILABLE (CRITERIO-4.4).
 */
const GEMINI_ATTEMPTS = 2;
const GEMINI_RETRY_BASE_MS = 400;

/** Solo estos merecen reintento: lo demás es definitivo y reintentar sería ruido. */
const TRANSIENT_AI_REASONS = new Set(['PROVIDER_ERROR', 'TIMEOUT', 'QUOTA_EXCEEDED']);

/** 400 INVALID_ARGUMENT: el modelo no acepta algún parámetro de la petición. */
function isInvalidArgument(error: unknown): boolean {
  if (readStatus(error) === 400) return true;
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('INVALID_ARGUMENT');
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
