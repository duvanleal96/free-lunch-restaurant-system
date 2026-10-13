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
    // 28 s: la Lambda de IA puede tardar hasta 25 y API Gateway corta a los 30. Con los
    // 12 s anteriores el tablero abortaba ANTES que el backend y el gerente veía el
    // asistente "colgado" aunque la respuesta estuviera en camino. Medido en AWS: 14-22 s
    // en frío, 0.3 s desde la caché de 60 s.
    timeoutMs: 28_000,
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
    // Mismo motivo. El copiloto es aún más lento que el briefing: con function calling
    // hace dos viajes al modelo, uno para decidir la herramienta y otro para redactar.
    timeoutMs: 28_000,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
