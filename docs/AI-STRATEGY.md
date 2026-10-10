# AI-STRATEGY.md — Bonus de IA

> *"No buscamos IA por moda, sino una solución que resuelva un problema real o mejore el producto."*
> — enunciado del reto

Decisión y trade-offs en [ADR-0007](adr/0007-estrategia-de-ia.md).

---

## 1. El problema real

El enunciado describe al usuario con precisión: **el gerente es exigente, pro-tecnología y
no es técnico**. De ahí salen tres necesidades que un dashboard tradicional no cubre:

| Lo que el dashboard muestra | Lo que el gerente necesita saber |
|---|---|
| 37 platos en `AWAITING_INGREDIENTS` | *"¿Vamos bien o vamos mal?"* |
| `tomato: 0`, `cheese: 2`, `meat: 8` | *"¿Qué va a frenar la jornada y qué hago al respecto?"* |
| Seis tablas que hay que correlacionar a ojo | *"¿Cuántos platos de pollo llevamos hoy?"* |

La IA no está aquí para hacer el sistema más inteligente, sino para **hacerlo legible por su
usuario real**.

## 2. Principio rector: el sistema calcula, el modelo narra

**Gemini nunca produce un número.** Recibe cifras ya calculadas por código determinista y las
convierte en lenguaje natural.

Esto no es una limitación conservadora, es la decisión técnica correcta: un LLM es la peor
herramienta posible para aritmética exacta sobre inventario, y la mejor para explicarle a una
persona no técnica qué significa el resultado. Usar cada herramienta para lo que sirve.

**Consecuencia práctica:** la IA no puede contradecir al dashboard, porque ambos leen la
misma API.

## 3. Las tres capacidades

### 3.1 Briefing de la jornada

`POST /ai/briefing` → párrafo ejecutivo en español, cacheado 60 s.

El servicio agrega métricas deterministas (platos entregados / en curso / esperando, p95 de
entrega, ingredientes críticos, compras exitosas vs. fallidas) y se las entrega al modelo con
una sola instrucción: redactarlas para alguien que no conoce el sistema.

> *"Van 128 platos entregados de 200. El ritmo es bueno: 12 platos por minuto. Hay 37 platos
> esperando tomate, que se agotó hace 3 minutos; la plaza lleva 4 intentos sin venderlo. Si
> sigue así, la cola de tomate se vuelve el freno de la jornada en unos 5 minutos."*

### 3.2 Alerta de cuello de botella

**El cálculo es exacto y trivial.** Con 6 recetas equiprobables, el consumo esperado del
ingrediente *i* por plato es la media de su cantidad entre las 6 recetas:

```
demanda_esperada(i) = platos_pendientes × media_recetas(cantidad_de_i)
criticidad(i)       = stock_actual(i) / demanda_esperada(i)
```

El ingrediente con menor criticidad es el cuello de botella. **Esto es una división, no un
problema de IA.** El modelo entra después, para explicar qué implica y qué conviene hacer.

### 3.3 Copiloto del gerente

`POST /ai/chat` → preguntas en lenguaje natural, respondidas con datos reales vía
**function calling**.

Herramientas disponibles (conjunto cerrado, **solo lectura**):

| Herramienta | Devuelve |
|---|---|
| `getInventory()` | Stock actual por ingrediente |
| `getOrdersSummary(range?)` | Pedidos y su estado |
| `getPurchaseHistory(ingredient?)` | Compras en la plaza, exitosas y fallidas |
| `getRecipes()` | Las 6 recetas con sus ingredientes |
| `getDishStatus(status?)` | Platos por estado |

```
Gerente: "¿por qué va tan lento?"
  → getDishStatus('AWAITING_INGREDIENTS') → 37
  → getInventory() → tomato: 0
  → getPurchaseHistory('tomato') → 4 intentos, 0 vendidos
Copiloto: "Hay 37 platos frenados por falta de tomate. La plaza lleva 4 intentos sin
           tener existencias; el sistema sigue reintentando solo. En cuanto haya,
           esos platos salen en cadena."
```

**No existe consulta libre ni herramienta de escritura.** El peor resultado posible de una
inyección de prompt es leer datos que ya son públicos en el dashboard.

## 4. Stack

| Componente | Elección | Por qué |
|---|---|---|
| Modelo | **Gemini (tier gratuito)** | Tier gratuito real sin tarjeta → la IA queda funcional en el despliegue sin generar costo, como exige el reto |
| Integración | `@google/genai` + function calling | Function calling estándar; no hace falta framework de agentes |
| Salida estructurada | JSON Schema en la respuesta | El briefing retorna campos tipados, no texto libre que haya que parsear |
| Aislamiento | Microservicio `ai-insights` propio | Si Gemini cae, el core no se entera |
| Puerto | `LlmProvider` | Cambiar a OpenAI o Bedrock = un adaptador nuevo, cero cambios en el dominio |
| Secreto | SSM Parameter Store (SecureString) | Nunca en el repositorio ni en el bundle |

## 5. Guardrails

| Riesgo | Control |
|---|---|
| **Alucinación de cifras** | Los números se inyectan ya calculados; el prompt prohíbe inventar y obliga a responder *"no tengo ese dato"* |
| **Inyección de prompt** | Herramientas cerradas y de solo lectura |
| **Gemini caído o sin cuota** | Degradación elegante: el panel de IA avisa, **el resto del dashboard sigue intacto** |
| **Latencia** | Timeout 10 s · briefing cacheado 60 s · respuesta en streaming en el chat |
| **Costo** | Tier gratuito + caché + tope de tokens por petición |
| **Tests no deterministas** | `StubLlmProvider` en tests: se verifica que los datos inyectados al prompt sean correctos, nunca la redacción |

## 6. Cómo se mide que aporta valor

| Métrica | Cómo se evalúa |
|---|---|
| Exactitud | Snapshot: toda cifra del briefing debe coincidir con la API. Tolerancia cero |
| Utilidad | Prueba con una persona no técnica: ¿puede decir si la jornada va bien tras 10 s de leer? |
| Anticipación | ¿La alerta de cuello de botella aparece **antes** de que el ingrediente llegue a 0? |
| Robustez | Con `ai-insights` apagado, el dashboard debe seguir 100 % funcional |

## 7. Qué dejé fuera a propósito

- **Que la IA ejecute compras anticipadas.** Técnicamente viable, pero es una decisión no
  determinista sobre dinero. Requeriría *human-in-the-loop* con aprobación explícita. Fuera de alcance.
- **RAG sobre documentación.** No hay corpus; los datos son estructurados y caben en el contexto.
- **Fine-tuning.** Innecesario: el dominio es pequeño y cerrado.
- **Un framework de agentes.** Cinco herramientas de solo lectura no justifican la dependencia.
