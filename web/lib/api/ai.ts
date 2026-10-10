import {
  BriefingResponseSchema,
  ChatResponseSchema,
  type BriefingResponse,
  type ChatRequest,
  type ChatResponse,
} from '@restaurant/contracts';
import { AI_BASE_URL, MOCK_AI_FAIL, USE_MOCK } from '@/lib/env';
import { ApiRequestError, request } from '@/lib/api/http';
import { mockGetBriefing, mockSendChat } from '@/lib/api/mock/engine';

/**
 * Servicio `ai-insights`. Un fallo aquí (503 AI_UNAVAILABLE, cuota agotada o
 * caída de Gemini) NUNCA puede afectar a los demás bloques del dashboard:
 * vive en sus propias queries y los componentes lo degradan (CRITERIO-4.4).
 */

/** POST /api/v1/ai/briefing */
export async function getBriefing(): Promise<BriefingResponse> {
  if (USE_MOCK) {
    await delay(600);
    if (MOCK_AI_FAIL) {
      throw new ApiRequestError('El asistente no está disponible.', 503, 'AI_UNAVAILABLE');
    }
    return BriefingResponseSchema.parse(mockGetBriefing());
  }
  return request({
    baseUrl: AI_BASE_URL,
    path: '/api/v1/ai/briefing',
    method: 'POST',
    body: {},
    schema: BriefingResponseSchema,
    timeoutMs: 12_000,
  });
}

/** POST /api/v1/ai/chat */
export async function sendChat(
  message: string,
  history: ChatRequest['history'],
): Promise<ChatResponse> {
  if (USE_MOCK) {
    await delay(700);
    if (MOCK_AI_FAIL) {
      throw new ApiRequestError('El asistente no está disponible.', 503, 'AI_UNAVAILABLE');
    }
    return ChatResponseSchema.parse(mockSendChat(message));
  }
  return request({
    baseUrl: AI_BASE_URL,
    path: '/api/v1/ai/chat',
    method: 'POST',
    body: { message, history },
    schema: ChatResponseSchema,
    timeoutMs: 15_000,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
