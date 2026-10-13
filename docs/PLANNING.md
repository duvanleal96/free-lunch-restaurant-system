# PLANNING.md — Jornada de Almuerzo Gratis

> Documento de planificación previo a la primera línea de código.
> Metodología: **ASDD — Agent Spec-Driven Development**.
> Autor: Duvan Leal · Fecha: 2026-10-09 · Plazo: 7 días

---

## 1. Cómo abordé el problema

Antes de escribir código hice tres cosas, en este orden:

1. **Traduje el enunciado a un requerimiento formal** (`.github/requirements/free-lunch-journey.md`):
   actores, flujo, 11 reglas de negocio, 10 restricciones técnicas y un Definition of Done medible.
2. **Busqué el problema difícil real.** No es "llamar un endpoint y restar stock". Es
   **contención sobre un recurso compartido escaso bajo ráfaga**. Todo lo demás es plomería.
3. **Fijé las decisiones arquitectónicas con ADRs** antes de implementar, para que cada
   elección tenga su contexto y su trade-off escritos (`docs/adr/`).

### El problema difícil, explícito

Si el gerente pide 50 platos y todos necesitan `tomato`, pero la bodega tiene 5 unidades:

| Riesgo | Síntoma si se implementa ingenuamente |
|---|---|
| **Race condition** | `read → modify → write` concurrente deja el inventario negativo. |
| **Thundering herd** | 45 llamadas simultáneas a la plaza por el mismo ingrediente. |
| **Sobrecompra** | Se compran 45 tomates cuando con 2 compras de 20 bastaba. |
| **Reserva parcial / deadlock** | El plato A toma `meat` y espera `cheese`; el B al revés. Ninguno avanza. |
| **Pérdida de pedidos** | Un servicio se cae a mitad de la saga y el plato queda huérfano. |
| **Bloqueo por la plaza** | `quantitySold: 0` repetido convierte un plato lento en un plato fallido. |

**Toda la arquitectura está diseñada alrededor de estos seis riesgos.** Las soluciones están
en §4; el mapeo riesgo → mitigación → test que lo prueba está en §8.

---

## 2. Decisiones arquitectónicas (resumen)

Cada decisión tiene su ADR con alternativas evaluadas y consecuencias.

| # | Decisión | Por qué | ADR |
|---|---|---|---|
| 1 | **Serverless sobre AWS Lambda**, no contenedores en VM | Escala sola ante la "avalancha", cero ops, $0 en Always Free, y es el *PLUS* del enunciado. Cada servicio conserva su `Dockerfile` para paridad local → cumple también el requisito literal. | [0001](adr/0001-serverless-sobre-contenedores.md) |
| 2 | **Event-driven con SQS FIFO** detrás de un puerto `EventBus` | Desacopla los 5 servicios, absorbe ráfagas y da reintentos + DLQ gratis. El puerto permite un adaptador Kafka/Redpanda local sin tocar el dominio. | [0002](adr/0002-bus-de-eventos.md) |
| 3 | **Arquitectura hexagonal** en cada microservicio | El dominio (las 11 reglas de negocio) queda sin dependencias de AWS → testeable en milisegundos y portable si mañana se migra a Kafka o a contenedores. | [0003](adr/0003-arquitectura-hexagonal.md) |
| 4 | **DynamoDB, una tabla por servicio** | Única base con Always Free real (25 GB) y escrituras condicionales atómicas — que es justo lo que necesita el inventario. RDS costaría dinero. | [0004](adr/0004-persistencia-dynamodb.md) |
| 5 | **Saga coreografiada con compensación**, no orquestador central | Sin punto único de falla ni servicio "dios". Cada servicio reacciona a eventos y sabe compensar. | [0005](adr/0005-saga-coreografiada.md) |
| 6 | **Tiempo real por polling de 2 s**, no WebSocket | API Gateway WebSocket sale del free tier a los 12 meses y añade estado de conexión. A 2 s el gerente lo percibe instantáneo. Documentado como evolución. | [0006](adr/0006-realtime-polling.md) |
| 7 | **IA: cálculo determinista + LLM solo para narrar** | No le pedimos al modelo que calcule stock: eso es aritmética exacta. Le pedimos que lo explique a un gerente no técnico y recomiende acción. | [0007](adr/0007-estrategia-de-ia.md) |

### La decisión que más debatí: Kafka vs. SQS FIFO

Mi instinto inicial fue Kafka. Lo descarté con datos:

- **En AWS no es gratis.** MSK provisionado ≈ USD 150/mes; MSK Serverless tiene cargo base por hora.
- **Gratis significa auto-hospedarlo en una VM**, lo que introduce un *single point of failure* —
  exactamente lo contrario del criterio #1 del reto ("escalabilidad y robustez").
- **La propiedad que yo quería de Kafka era una sola:** que las operaciones sobre un mismo
  ingrediente se serialicen. Eso lo da `MessageGroupId` en SQS FIFO, idéntico a particionar por key.

**Resolución:** el dominio publica contra un puerto `EventBus`. Producción usa `SqsFifoEventBus`;
`docker-compose` local usa `KafkaEventBus` (Redpanda). El diseño queda demostrablemente
agnóstico al broker, que vale más que la elección de broker en sí.

---

## 3. Stack

| Capa | Elección | Justificación |
|---|---|---|
| **Runtime** | Node.js 22 LTS + TypeScript 5 (`strict`, ESM) | Exigido por el reto. `strict` porque el dominio tiene invariantes que el compilador puede proteger. |
| **HTTP** | Handlers Lambda nativos + `node:http` en local | **Sin Express/Nest** (prohibido). Lambda hace este veto natural, no forzado. |
| **Bus** | SQS FIFO + SNS FIFO (fan-out) | Orden por clave, deduplicación, DLQ, reintentos y escalado de consumidores sin código. |
| **Persistencia** | DynamoDB on-demand | `ConditionExpression` + `TransactWriteItems` resuelven la concurrencia sin locks. |
| **Validación** | Zod | Un solo esquema sirve de tipo TS, validador de request y contrato de evento. |
| **IaC** | AWS CDK (TypeScript) | Infraestructura en el mismo lenguaje que los servicios; sin licencias (Serverless Framework v4 exige registro). |
| **Build** | esbuild | Bundles de ~1 MB → arranques en frío por debajo de 200 ms. |
| **Tests** | Vitest + Testcontainers (DynamoDB Local) + k6 (carga) | Unitarios rápidos sobre dominio puro; integración real contra DynamoDB; k6 para probar la avalancha. |
| **Frontend** | Next.js 15 + React 19 + Tailwind + shadcn/ui + TanStack Query | Deploy gratis en Vercel. El veto a frameworks aplica al backend. |
| **IA** | Google Gemini (tier gratuito) + function calling | Tier gratuito real sin tarjeta → la IA queda funcional en el despliegue sin generar costo. |
| **Monorepo** | pnpm workspaces | Contratos compartidos con tipos, despliegue independiente por servicio. |
| **CI/CD** | GitHub Actions + OIDC a AWS | Sin credenciales de larga vida en el repo. |

---

## 4. Arquitectura

### Microservicios (5)

| Servicio | Responsabilidad | Tabla propia | Por qué es un servicio aparte |
|---|---|---|---|
| **orders** | Recibe el pedido del gerente, agrega el estado de la jornada, expone la API pública | `orders` | Es el único expuesto a internet; su perfil de carga (lectura del dashboard) no se parece al del resto. |
| **kitchen** | Asigna receta aleatoria, lleva la saga del plato, entrega | `dishes` | Dueño de la máquina de estados del plato. |
| **warehouse** | Inventario y reservas atómicas | `inventory` | Punto de contención; debe poder escalar y fallar de forma aislada. |
| **market** | Compras a la API de Alegra, reintentos, historial | `purchases` | Aísla el único sistema externo e inestable. Su circuit breaker no debe tumbar nada más. |
| **ai-insights** | Briefing, copiloto y detección de cuellos de botella | *(solo lectura)* | Dependencia de un tercero (Gemini); si falla, el core sigue operando. |

```
   Gerente
      │ HTTPS
┌─────▼──────────────┐
│ Next.js en Vercel  │◀── polling 2s ──┐
└─────┬──────────────┘                 │
      │ Lambda Function URL            │
┌─────▼──────────────┐                 │
│   orders-service   │─────────────────┘
└─────┬──────────────┘
      │ OrderPlaced
┌─────▼─────────────────────────────────────────┐
│      SNS FIFO  ·  restaurant-events           │
└──┬──────────┬───────────┬───────────┬─────────┘
   │          │           │           │     (cada uno con su SQS FIFO + DLQ)
┌──▼────┐ ┌───▼─────┐ ┌───▼────┐ ┌────▼───────┐
│kitchen│ │warehouse│ │ market │ │ai-insights │
└───┬───┘ └────┬────┘ └───┬────┘ └─────┬──────┘
    │          │          │            │
 dishes    inventory  purchases     Gemini API
                          │
                          └──▶ recruitment.alegra.com/api/farmers-market/buy
```

### La saga de un plato

```
POST /orders {quantity:50}
  └─▶ Order(PENDING)  ──OrderPlaced──▶  kitchen
        └─▶ crea 50 Dish, receta aleatoria c/u  ──DishCreated[dishId]──▶ warehouse
              └─▶ TransactWriteItems: descuenta TODOS los ingredientes, atómico
                    ├── éxito ──IngredientsReserved──▶ kitchen ─▶ PREPARING ─▶ DELIVERED
                    └── falla  ──IngredientsShortage{missing[]}──▶ market
                          └─▶ compra SOLO lo faltante ──IngredientsPurchased──▶ warehouse
                                └─▶ ADD quantity (atómico) ─▶ reintento del plato
  DishDelivered ──▶ orders: contador atómico; al llegar a 50 ─▶ Order(COMPLETED)
```

### Cómo se resuelve cada riesgo de §1

| Riesgo | Mitigación |
|---|---|
| **Race condition** | `UpdateItem` con `ConditionExpression: quantity >= :needed`. La correctitud vive en la escritura atómica de DynamoDB, **no** en el orden del broker. `ConditionalCheckFailedException` se mapea a un error de dominio, no a un 500. |
| **Reserva parcial / deadlock** | `TransactWriteItems`: los N ingredientes de un plato se descuentan **todo o nada**, en una sola operación. No hay estado intermedio que pueda bloquear a otro plato. |
| **Thundering herd** | La cola del market es FIFO con `MessageGroupId = <ingrediente>`. SQS FIFO solo entrega **un mensaje en vuelo por grupo** → *single-flight* natural: máximo una compra concurrente por ingrediente, sin locks ni semáforos. |
| **Sobrecompra** | Antes de llamar a la plaza, el consumer **relee el stock actual**. Si otra compra ya cubrió el faltante, descarta el mensaje sin comprar. |
| **Pérdida de pedidos** | Cada consumer es **idempotente** (tabla `idempotency` con `attribute_not_exists`, TTL 24 h). Lo no procesado vuelve a la cola; tras 3 intentos va a la DLQ y queda visible, nunca se pierde. |
| **Bloqueo por la plaza** | `quantitySold: 0` es una respuesta de **negocio**, no un error: se reencola con backoff exponencial + jitter. Circuit breaker si la API cae del todo. El plato queda `AWAITING_INGREDIENTS`, nunca `FAILED` por esto. |

### Las 6 recetas

| Receta | Ingredientes |
|---|---|
| Classic Burger | meat ×1, cheese ×1, lettuce ×1, tomato ×1, ketchup ×1 |
| Chicken Rice Bowl | chicken ×1, rice ×2, onion ×1 |
| Garden Salad | lettuce ×2, tomato ×1, lemon ×1, onion ×1 |
| Loaded Fries | potato ×2, cheese ×1, ketchup ×1 |
| Lemon Chicken | chicken ×2, lemon ×1, potato ×1 |
| Meat & Cheese Rice | meat ×1, rice ×1, cheese ×1, onion ×1 |

Las 6 cubren los 10 ingredientes y tienen tamaños distintos (3 a 5), para que la contención
sea desigual y el sistema se vea trabajando de verdad.

---

## 5. Estructura del repositorio

Organizada para que un equipo pueda trabajarla en paralelo: cada servicio se despliega solo,
y lo compartido son contratos, nunca lógica de negocio.

```
free-lunch-restaurant-system/
├── docs/
│   ├── PLANNING.md              ← este documento
│   ├── ARCHITECTURE.md          ← diagramas y contratos de eventos
│   ├── AI-STRATEGY.md           ← enfoque y stack del Bonus de IA
│   └── adr/                     ← 7 decisiones arquitectónicas
├── packages/
│   ├── contracts/               ← esquemas Zod de eventos y API (única fuente de tipos)
│   └── platform/                ← puerto EventBus + adaptadores, logger, idempotencia, retry
├── services/
│   ├── orders/      ├── kitchen/   ├── warehouse/   ├── market/   └── ai-insights/
│   │   └── cada uno: Dockerfile · src/{domain,application,infrastructure} · tests
├── infra/                       ← AWS CDK
├── web/                         ← Next.js (dashboard del gerente)
├── load/                        ← escenarios k6
├── docker-compose.yml           ← LocalStack + Redpanda + los 5 servicios
├── .github/ + .claude/          ← framework ASDD (specs, agentes, reglas)
└── CLAUDE.md                    ← diccionario de dominio y reglas activas
```

**Regla de dependencias, verificada en CI con `dependency-cruiser`:**
`domain` no importa nada de `infrastructure` ni del SDK de AWS. Si alguien lo rompe, el build falla.

---

## 6. Plan de ejecución — 7 días

| Día | Entregable | Hecho cuando… |
|---|---|---|
| **0** · Planeación | ASDD instalado, requerimiento, PLANNING, 7 ADRs, spec en `DRAFT` | La spec está aprobada (`status: APPROVED`) |
| **1** · Cimientos | Monorepo pnpm, `contracts`, `platform` (puerto `EventBus` + adaptadores SQS y Kafka), `docker-compose`, CI con lint+test | `docker-compose up` levanta todo y el pipeline pasa en verde |
| **2** · El núcleo difícil | `warehouse` + `market` con reserva atómica, single-flight, idempotencia y backoff | Test de concurrencia: 100 reservas simultáneas, inventario jamás negativo |
| **3** · La saga | `kitchen` + `orders`, máquina de estados, compensación, contadores atómicos | Un pedido de 20 platos llega a `COMPLETED` end-to-end en local |
| **4** · Despliegue | CDK: Lambdas, colas FIFO, DLQ, tablas, Function URLs, IAM mínimo, budget alarm | Smoke test contra AWS en verde desde GitHub Actions |
| **5** · Interfaz | Next.js con los 5 bloques, botón idempotente, estados claros, desplegado en Vercel | Una persona no técnica la usa sin que yo le explique nada |
| **6** · Bonus de IA | `ai-insights`: briefing, copiloto con function calling, detección de cuello de botella | La IA responde con datos reales del despliegue |
| **7** · Endurecer | k6 con 500 platos, cobertura ≥ 80 %, README, diagramas, video, repo privado + colaborador | Checklist de entregables completo |

**Ruta crítica:** días 2–3. Si algo se desborda, lo que se recorta es el adaptador Kafka local
(día 1) y los tests E2E de Playwright (día 7) — nunca los tests de concurrencia del día 2,
porque son los que prueban la tesis central del diseño.

### Orden de trabajo ASDD

```
/generate-spec free-lunch-journey      → spec DRAFT
[revisión humana → APPROVED]
/asdd-orchestrate free-lunch-journey   → backend ∥ frontend ∥ db → tests ∥ → QA
/risk-identifier · /performance-analyzer · /gherkin-case-generator
```

---

## 7. Costos — objetivo USD 0.00

Se despliega en una **cuenta AWS personal creada para el reto**, no en ninguna cuenta
corporativa: un proyecto personal no debe vivir en la infraestructura de un empleador.

Las cuentas creadas después de julio de 2025 entran en el **Free Plan**: USD 100 de
crédito inicial (ampliables a 200 completando actividades de onboarding) y cierre
automático a los 6 meses o al agotar el crédito. Las cuotas **Always Free** —Lambda,
SQS, DynamoDB— aplican igualmente. Para un reto que debe estar accesible unas semanas,
el crédito sobra con holgura.

| Servicio | Cuota Always Free | Uso estimado en demo | Costo |
|---|---|---|---|
| Lambda | 1 M req + 400 k GB-s / mes | ~50 k invocaciones | $0.00 |
| SQS | 1 M requests / mes | ~100 k | $0.00 |
| DynamoDB | 25 GB + 25 RCU/WCU | < 50 MB | $0.00 |
| CloudWatch Logs | 5 GB / mes | < 1 GB (retención 7 días) | $0.00 |
| Lambda Function URLs | sin cargo adicional | — | $0.00 |
| SNS FIFO | fuera de Always Free | ~50 k publicaciones | < $0.02 |
| Vercel · Gemini · GitHub | tiers gratuitos | — | $0.00 |

**Servicios prohibidos en este proyecto** (cada uno rompería el objetivo de costo):
NAT Gateway · Application Load Balancer · RDS/Aurora · MSK · API Gateway REST · Fargate.

**Guardrails desde el día 1:** AWS Budget con alerta en USD 1, retención de logs a 7 días,
Lambdas con `reservedConcurrency` tope, y DynamoDB on-demand (sin capacidad provisionada ociosa).

---

## 8. Riesgos y estrategia de pruebas

| # | Riesgo | Sev. | Mitigación | Test que lo prueba |
|---|---|---|---|---|
| R1 | Inventario negativo bajo concurrencia | **Alta** | Escritura condicional atómica + transacción | `warehouse`: 100 reservas paralelas sobre stock 5 → exactamente 5 éxitos |
| R2 | Sobrecompra en la plaza | **Alta** | FIFO por ingrediente + relectura de stock previa | `market`: 50 faltantes del mismo ingrediente → ≤ N llamadas reales |
| R3 | La API de Alegra cae o devuelve 0 siempre | **Alta** | Backoff + jitter + circuit breaker; el plato espera, no falla | Mock del gateway devolviendo 0 → el sistema no se bloquea ni pierde platos |
| R4 | Evento procesado dos veces | **Alta** | Idempotencia con `attribute_not_exists` + TTL | Reinyectar el mismo `eventId` → un solo efecto |
| R5 | Arranque en frío degrada la experiencia | Media | esbuild + bundles mínimos; el flujo es asíncrono, el usuario no espera | Medición de p95 de cold start |
| R6 | Deadlock por reserva parcial | **Alta** | `TransactWriteItems` todo-o-nada | Dos platos con ingredientes cruzados en paralelo → ambos progresan |
| R7 | La IA inventa datos (alucinación) | Media | El cálculo es determinista; el LLM solo narra sobre datos inyectados vía tools | Snapshot: números del briefing == números de la API |
| R8 | Costo inesperado en AWS | Media | Budget alarm + lista de servicios prohibidos + revisión de CDK en PR | Revisión manual del `cdk diff` |
| R9 | Límite de free tier de Gemini | Baja | Caché de 60 s del briefing + degradación elegante si falla | El dashboard funciona con `ai-insights` caído |

### Pirámide de pruebas

- **Unitarios (~70 %)** — dominio puro, sin I/O. Milisegundos. Cobertura ≥ 80 % obligatoria en CI.
- **Integración (~20 %)** — contra DynamoDB Local y SQS de LocalStack vía Testcontainers.
- **E2E (~10 %)** — Playwright: el gerente pide 10 platos y los ve entregados.
- **Carga (k6)** — 500 platos en ráfaga. Criterios: 0 inventario negativo, 0 platos perdidos,
  p95 de ingreso del pedido < 500 ms.

---

## 9. Bonus de IA — resumen

Detalle completo en [`docs/AI-STRATEGY.md`](AI-STRATEGY.md).

**Problema real que resuelve:** el enunciado dice que el gerente **no es técnico**. Un tablero
con colas, estados y contadores le dice *qué* está pasando, pero no *qué significa* ni *qué hacer*.

**Tres capacidades, con una división de trabajo deliberada:**

| Capacidad | Quién calcula | Qué hace el LLM |
|---|---|---|
| **Briefing de la jornada** | El sistema agrega las métricas | Las redacta como un párrafo que el gerente entiende |
| **Alerta de cuello de botella** | Aritmética exacta: `stock ÷ demanda esperada` según la distribución de recetas | Explica cuál ingrediente va a frenar la jornada y qué conviene hacer |
| **Copiloto del gerente** | *Function calling* sobre 5 herramientas de **solo lectura** | Traduce la pregunta en llamadas a esas herramientas y responde con los datos devueltos |

**El principio:** *el modelo nunca calcula, solo narra.* Los números salen de la misma API que
alimenta el dashboard, así que la IA no puede contradecirlo. El conjunto de herramientas es
cerrado y de solo lectura — no hay consultas libres ni escrituras, lo que cierra la puerta a
inyección de prompts con efectos reales.

---

## 10. Definition of Done del entregable

- [ ] URL pública funcionando, con costo facturado USD 0.00
- [ ] Repositorio privado con `scouting@alegra.com` como colaborador
- [ ] `PLANNING.md` + `ARCHITECTURE.md` + `AI-STRATEGY.md` + 7 ADRs
- [ ] 5 microservicios, cada uno con su `Dockerfile`
- [ ] Cero frameworks HTTP en el backend (verificado en CI contra `package.json`)
- [ ] Los 5 bloques de visualización en el dashboard
- [ ] IA funcional en el despliegue, no solo en local
- [ ] Cobertura ≥ 80 % en dominio · k6 en verde con 500 platos
- [ ] Prueba de usuario con una persona no técnica, con feedback aplicado
- [ ] README con instrucciones de ejecución local en un solo comando
