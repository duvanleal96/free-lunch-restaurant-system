# ADR-0007 — IA: el sistema calcula, el modelo narra

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

El reto pide integrar IA de forma libre, pero con una advertencia explícita:
*"no buscamos IA por moda, sino una solución que resuelva un problema real"*.

El problema real está en el propio enunciado: **el gerente no es técnico**. Un tablero con
colas, estados y contadores le dice *qué* pasa, pero no *qué significa* ni *qué hacer*.

## Alternativas descartadas

| Idea | Por qué no |
|---|---|
| Chatbot genérico sobre documentación | No usa datos del sistema; no aporta valor operativo |
| LLM que decide qué comprar y ejecuta la compra | Decisión no determinista sobre dinero real. Inaceptable |
| LLM que calcula el inventario o proyecta demanda | **Es aritmética exacta.** Un modelo de lenguaje es la peor herramienta posible para eso |
| Generación de recetas con IA | Las 6 recetas son fijas por el enunciado |

## Decisión

**El sistema calcula; el modelo narra.** Gemini (tier gratuito) nunca produce un número:
recibe números ya calculados y los convierte en lenguaje que el gerente entiende.

| Capacidad | Quién calcula | Qué aporta el LLM |
|---|---|---|
| **Briefing de la jornada** | Agregación determinista de métricas | Un párrafo en español claro, sin jerga |
| **Alerta de cuello de botella** | `stock ÷ demanda esperada`, donde la demanda esperada sale de la distribución conocida de las 6 recetas | Explica cuál ingrediente frenará la jornada y qué conviene hacer |
| **Copiloto del gerente** | *Function calling* sobre 5 herramientas de **solo lectura** | Traduce la pregunta en llamadas y responde con lo que devuelven |

### El cálculo del cuello de botella es trivial y exacto

Con 6 recetas equiprobables, el consumo esperado del ingrediente *i* por plato es la media de
su cantidad entre las 6 recetas. Para *N* platos pendientes: `demanda = N × media_i`.
El ingrediente con menor `stock_i / demanda_i` es el cuello de botella.

Esto es aritmética de una línea. **Pedírselo a un LLM sería a la vez más caro, más lento y
menos confiable.** El modelo entra después, para explicar el resultado.

### Herramientas del copiloto (cerradas y de solo lectura)

`getInventory` · `getOrdersSummary` · `getPurchaseHistory` · `getRecipes` · `getDishStatus`

No hay consulta libre, ni SQL generado, ni ninguna herramienta de escritura. Aunque alguien
intentara una inyección de prompt, el peor resultado posible es leer datos que ya son públicos
en el dashboard.

## Guardrails

| Riesgo | Control |
|---|---|
| Alucinación de cifras | Los números vienen de la misma API que alimenta el dashboard; el prompt prohíbe inventar y obliga a responder "no tengo ese dato" |
| Inyección de prompt | Conjunto de herramientas cerrado y de solo lectura |
| Caída o cuota de Gemini | Degradación elegante: el panel de IA muestra un aviso y **el resto del dashboard sigue funcionando** |
| Latencia | Timeout de 10 s; briefing cacheado 60 s |
| Costo | Tier gratuito de Gemini + caché + límite de tokens por petición |
| No determinismo en tests | Puerto `LlmProvider` con `StubLlmProvider`; se testea que los datos inyectados al prompt sean correctos, no la redacción del modelo |

## Consecuencias

**Positivas** — valor real y medible para el usuario descrito en el enunciado; la IA no puede
contradecir al dashboard porque bebe de la misma fuente; $0; aislada en su propio servicio,
así que su indisponibilidad no afecta al core.

**Negativas** — depende de un tercero (mitigado por la degradación elegante); la calidad de la
redacción no es testeable de forma determinista (se testea la capa de datos, no la prosa).

**Se revisaría si:** se quisiera que la IA actúe (compras automáticas anticipadas). Eso exigiría
un bucle *human-in-the-loop* con aprobación explícita del gerente, y un ADR nuevo.
