import type { BriefingResponse } from '@restaurant/contracts';
import { AnswerQuestionUseCase } from '../../application/answer-question.use-case.js';
import { GenerateBriefingUseCase } from '../../application/generate-briefing.use-case.js';
import { ReadOnlyToolRegistry } from '../../application/tools/read-only-tool-registry.js';
import { AiUnavailableError } from '../../domain/errors.js';
import type { LlmProvider } from '../../domain/ports/llm-provider.port.js';
import { loadEnv, type Env } from '../../config/env.js';
import { InMemoryTtlCache } from '../cache/in-memory-ttl-cache.adapter.js';
import { RestaurantApiReader } from '../data/restaurant-api.adapter.js';
import { GeminiProvider } from '../llm/gemini-provider.adapter.js';
import { createLogger, type Logger } from '../observability/logger.js';
import { createSsmClient, SsmSecretReader } from '../secrets/ssm-secret-reader.adapter.js';
import { StaticSecretReader } from '../secrets/static-secret-reader.adapter.js';
import { SystemClock } from '../system-clock.adapter.js';

export interface Container {
  readonly env: Env;
  readonly logger: Logger;
  readonly briefing: GenerateBriefingUseCase;
  readonly chat: AnswerQuestionUseCase;
  /** Error de configuración detectado al arrancar; degrada a 503, no tumba la Lambda. */
  readonly configError: AiUnavailableError | null;
}

/**
 * Composition root. Se construye UNA vez por contenedor (reuso en caliente) y
 * nunca lanza: si falta configuración se registra y los handlers responden
 * `503 AI_UNAVAILABLE` (CRITERIO-4.4).
 */
export function createContainer(): Container {
  const { env, issues } = loadEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const clock = new SystemClock();

  if (issues.length > 0) {
    logger.warn('Configuración incompleta del servicio de IA', { issues });
  }

  const reader = new RestaurantApiReader({
    baseUrl: env.DASHBOARD_API_URL ?? '',
    timeoutMs: env.DASHBOARD_TIMEOUT_MS,
  });
  const llm = createLlmProvider(env, clock);
  const cache = new InMemoryTtlCache<BriefingResponse>(clock);

  return {
    env,
    logger,
    configError:
      env.DASHBOARD_API_URL === undefined ? new AiUnavailableError('MISCONFIGURED') : null,
    briefing: new GenerateBriefingUseCase(reader, llm, cache, clock, {
      cacheTtlMs: env.BRIEFING_CACHE_TTL_MS,
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    }),
    chat: new AnswerQuestionUseCase(llm, new ReadOnlyToolRegistry(reader), {
      maxOutputTokens: env.GEMINI_MAX_OUTPUT_TOKENS,
    }),
  };
}

function createLlmProvider(env: Env, clock: SystemClock): LlmProvider {
  return new GeminiProvider({
    model: env.GEMINI_MODEL,
    timeoutMs: env.GEMINI_TIMEOUT_MS,
    apiKeyResolver: createApiKeyResolver(env, clock),
  });
}

/**
 * La API key sale de SSM Parameter Store (SecureString). `GEMINI_API_KEY` es una
 * escotilla de desarrollo local; en AWS solo se inyecta `GEMINI_API_KEY_PARAM`.
 */
function createApiKeyResolver(env: Env, clock: SystemClock): () => Promise<string> {
  if (env.GEMINI_API_KEY !== undefined) {
    const reader = new StaticSecretReader(env.GEMINI_API_KEY);
    return () => reader.read();
  }

  const parameterName = env.GEMINI_API_KEY_PARAM;
  if (parameterName === undefined) {
    return () => Promise.reject(new AiUnavailableError('MISSING_API_KEY'));
  }

  const reader = new SsmSecretReader(createSsmClient(env.AWS_REGION), clock);
  return () => reader.read(parameterName);
}

let cached: Container | null = null;

/** Singleton perezoso del contenedor: una sola construcción por contenedor Lambda. */
export function getContainer(): Container {
  cached ??= createContainer();
  return cached;
}
