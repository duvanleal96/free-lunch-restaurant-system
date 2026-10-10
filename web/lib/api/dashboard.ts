import { DashboardResponseSchema, type DashboardResponse } from '@restaurant/contracts';
import { API_BASE_URL, USE_MOCK } from '@/lib/env';
import { request } from '@/lib/api/http';
import { mockGetDashboard } from '@/lib/api/mock/engine';

/** GET /api/v1/dashboard — los cinco bloques de HU-03 en una sola respuesta. */
export async function getDashboard(): Promise<DashboardResponse> {
  if (USE_MOCK) {
    await delay(120);
    return DashboardResponseSchema.parse(mockGetDashboard());
  }
  return request({
    baseUrl: API_BASE_URL,
    path: '/api/v1/dashboard',
    schema: DashboardResponseSchema,
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
