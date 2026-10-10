# `ai-insights`

> **El sistema calcula, el modelo narra.** Gemini nunca produce un número
> ([ADR-0007](../../docs/adr/0007-estrategia-de-ia.md), RN-14).

Microservicio aislado que implementa HU-04. Si se cae, el resto del dashboard sigue
100 % funcional: no lo consume nadie en el camino crítico de la jornada.

## Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/api/v1/ai/briefing` | Resumen ejecutivo en español. Caché de 60 s (CRITERIO-4.1) |
| `POST` | `/api/v1/ai/chat` | Copiloto con *function calling* de solo lectura (CRITERIO-4.3) |
| `GET` | `/api/v1/ai/health` | Liveness + modelo configurado |

Ambos endpoints de IA responden `503 AI_UNAVAILABLE` con el formato de error uniforme
cuando Gemini falla, se queda sin cuota o no está configurado. **Nunca propagan un 5xx
crudo** (CRITERIO-4.4).

## Qué calcula el código y qué narra el modelo

```
demanda_esperada(i) = platos_pendientes × EXPECTED_CONSUMPTION_PER_DISH[i]
criticidad(i)       = stock_actual(i) / demanda_esperada(i)
```

El ingrediente de menor criticidad es el cuello de botella. Lo calcula
`src/domain/bottleneck.ts` y viaja tal cual al campo `bottleneck` de la respuesta.
El modelo recibe ese resultado ya calculado y solo lo explica en español
(`src/domain/prompts.ts`). El prompt del sistema prohíbe explícitamente inventar,
calcular o estimar cifras, y obliga a responder *"No tengo ese dato."* cuando falte
información.

## Las 5 herramientas del copiloto

Conjunto **cerrado** y de **solo lectura** (`src/domain/tool-catalog.ts`):
`getInventory`, `getOrdersSummary`, `getPurchaseHistory`, `getRecipes`, `getDishStatus`.

No existe consulta libre ni herramienta de escritura. Si el modelo pide cualquier otro
nombre, `ReadOnlyToolRegistry` lo rechaza sin ejecutar nada y le devuelve un error
(CRITERIO-4.5). El peor resultado posible de una inyección de prompt es leer datos que
ya son públicos en el dashboard.

## Fuente de datos

Única: la **API pública** del servicio `orders` (`DASHBOARD_API_URL`). El servicio no
toca las tablas DynamoDB de nadie (regla database-per-service). Como lee exactamente lo
mismo que el dashboard, la IA no puede contradecirlo.

## Variables de entorno

| Variable | Obligatoria | Por defecto | Descripción |
|---|---|---|---|
| `DASHBOARD_API_URL` | sí | — | Base URL de la Function URL del servicio `orders` |
| `GEMINI_API_KEY_PARAM` | sí (en AWS) | — | **Nombre** del parámetro SSM (SecureString) con la API key |
| `GEMINI_API_KEY` | no | — | Escotilla solo para desarrollo local. Nunca en AWS ni en el repo |
| `GEMINI_MODEL` | no | `gemini-2.5-flash` | Modelo de Gemini a usar |
| `GEMINI_TIMEOUT_MS` | no | `10000` | Timeout hacia Gemini (tope duro de 10 s) |
| `GEMINI_MAX_OUTPUT_TOKENS` | no | `1024` | Tope de tokens por respuesta (control de costo) |
| `DASHBOARD_TIMEOUT_MS` | no | `5000` | Timeout hacia la API de `orders` |
| `BRIEFING_CACHE_TTL_MS` | no | `60000` | TTL de la caché del briefing (CRITERIO-4.1) |
| `AWS_REGION` | no | `us-east-1` | Región para el cliente de SSM |
| `LOG_LEVEL` | no | `info` | `debug \| info \| warn \| error` |

**La API key nunca está en el repositorio ni en la imagen Docker.** Solo viaja el nombre
del parámetro; el valor se resuelve en caliente contra SSM Parameter Store con
`WithDecryption: true` y se cachea 5 minutos en memoria.

Sin `GEMINI_API_KEY_PARAM` o sin `DASHBOARD_API_URL` el servicio **arranca igual** y
responde `503 AI_UNAVAILABLE`; no se cae al importar el módulo.

### Sobre el modelo

`gemini-2.5-flash` es del **tier gratuito** de la API de Gemini y soporta las dos cosas
que este servicio necesita: *function calling* y salida estructurada con JSON Schema.
Si el nombre cambia o la cuota del modelo se agota, basta con cambiar `GEMINI_MODEL` sin
tocar código; alternativas válidas: `gemini-2.0-flash` o el alias `gemini-flash-latest`.

## Arquitectura

```
src/domain/          entidades, cálculo determinista, prompts y PUERTOS (sin SDKs)
src/application/     casos de uso, orquesta puertos
src/infrastructure/  adaptadores: handlers Lambda, Gemini, SSM, cliente HTTP, caché
src/config/          validación de entorno con Zod (sin lanzar: degrada, no crashea)
```

`src/domain/` no importa `@google/genai`, `@aws-sdk/*` ni `node:*`. Cambiar a OpenAI o
Bedrock es escribir un adaptador nuevo del puerto `LlmProvider`.

**Cero frameworks HTTP.** El handler trabaja directamente sobre `APIGatewayProxyEventV2`
de la Lambda Function URL.

`StubLlmProvider` (`src/infrastructure/llm/stub-llm-provider.adapter.ts`) permite tests
deterministas: expone `requests` para afirmar sobre los datos inyectados al prompt, nunca
sobre la redacción del modelo.

## Build

```bash
pnpm --filter @restaurant/ai-insights typecheck   # tsc strict
pnpm --filter @restaurant/ai-insights build       # esbuild -> dist/index.mjs

# Imagen Lambda. El contexto de build es la RAÍZ del monorepo:
docker build -f services/ai-insights/Dockerfile -t ai-insights .
```
