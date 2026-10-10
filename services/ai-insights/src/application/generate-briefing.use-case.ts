import { z } from 'zod';
import { BriefingResponseSchema, type BriefingResponse } from '@restaurant/contracts';
import { calculateBottleneck } from '../domain/bottleneck.js';
import { buildJourneyMetrics } from '../domain/journey-metrics.js';
import {
  BRIEFING_RESPONSE_SCHEMA,
  BRIEFING_SYSTEM_PROMPT,
  buildBriefingPrompt,
} from '../domain/prompts.js';
import { AiUnavailableError } from '../domain/errors.js';
import type { Clock } from '../domain/ports/clock.port.js';
import type { TtlCache } from '../domain/ports/cache.port.js';
import type { LlmProvider } from '../domain/ports/llm-provider.port.js';
import type { RestaurantDataReader } from '../domain/ports/restaurant-data-reader.port.js';

/** Lo ÚNICO que aporta el modelo: prosa. Ninguna cifra estructurada. */
const NarrationSchema = z.object({
  summary: z.string().min(1),
  recommendations: z.array(z.string().min(1)).max(5).default([]),
});

export const BRIEFING_CACHE_KEY = 'briefing:current';

export interface GenerateBriefingOptions {
  readonly cacheTtlMs: number;
  readonly maxOutputTokens: number;
}

/**
 * CRITERIO-4.1 y 4.2. El sistema calcula, el modelo narra:
 * las cifras salen de `GET /api/v1/dashboard` y del cálculo determinista de criticidad.
 */
export class GenerateBriefingUseCase {
  constructor(
    private readonly reader: RestaurantDataReader,
    private readonly llm: LlmProvider,
    private readonly cache: TtlCache<BriefingResponse>,
    private readonly clock: Clock,
    private readonly options: GenerateBriefingOptions,
  ) {}

  async execute(): Promise<BriefingResponse> {
    const cached = this.cache.get(BRIEFING_CACHE_KEY);
    if (cached) return { ...cached, cached: true };

    const dashboard = await this.readDashboard();
    const metrics = buildJourneyMetrics(dashboard);
    const bottleneck = calculateBottleneck(metrics.inventory, metrics.pendingDishes);

    const narration = await this.narrate(metrics, bottleneck);

    const briefing = BriefingResponseSchema.parse({
      summary: narration.summary,
      bottleneck,
      recommendations: narration.recommendations,
      generatedAt: this.clock.nowIso(),
      cached: false,
    });

    this.cache.set(BRIEFING_CACHE_KEY, briefing, this.options.cacheTtlMs);
    return briefing;
  }

  private async readDashboard() {
    try {
      return await this.reader.getDashboard();
    } catch (cause) {
      throw new AiUnavailableError('DATA_UNAVAILABLE', { cause });
    }
  }

  private async narrate(
    metrics: ReturnType<typeof buildJourneyMetrics>,
    bottleneck: ReturnType<typeof calculateBottleneck>,
  ): Promise<z.infer<typeof NarrationSchema>> {
    const result = await this.llm.generate({
      systemInstruction: BRIEFING_SYSTEM_PROMPT,
      messages: [{ role: 'user', text: buildBriefingPrompt(metrics, bottleneck) }],
      responseSchema: BRIEFING_RESPONSE_SCHEMA,
      maxOutputTokens: this.options.maxOutputTokens,
      temperature: 0.2,
    });

    if (result.kind !== 'text') {
      throw new AiUnavailableError('INVALID_MODEL_OUTPUT');
    }

    const parsed = NarrationSchema.safeParse(safeJsonParse(result.text));
    if (!parsed.success) {
      throw new AiUnavailableError('INVALID_MODEL_OUTPUT', { cause: parsed.error });
    }
    return parsed.data;
  }
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
