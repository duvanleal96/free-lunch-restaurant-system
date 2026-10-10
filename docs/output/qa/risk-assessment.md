# Evaluación de Riesgos de Calidad — Free Lunch Restaurant System

> Fase 4 ASDD · skill `/risk-identifier` · spec `SPEC-001` (APPROVED) · Regla ASD: Alto = obligatorio y bloquea el release, Medio = recomendado (documentar si se omite), Bajo = opcional.
> Este documento audita `docs/PLANNING.md` §8 (R1..R9) contra el código que realmente se construyó. No repite la matriz de planeación: la corrige.

## 0. Cómo leer este documento

**Método.** Todo sale de leer código, infraestructura (CDK), tests y docs. No ejecuté tests, no desplegué y no llamé a la plaza de Alegra. Cada hallazgo lleva una etiqueta:

- **[V] Verificado por lectura:** el defecto o la ausencia se ve directamente en el código/config citado. No depende de medir nada.
- **[I] Inferido:** se deduce de la semántica de AWS/DynamoDB/SQS y de la arquitectura. La magnitud o la probabilidad exacta exige medición (ver "Cómo se verificaría").

**Nivel ASD vs. probabilidad.** El nivel ASD sale de los factores de la regla (qué tan obligatorio es probar). Aparte, cada riesgo lleva su **probabilidad en esta demo** para que un Alto de baja probabilidad no se confunda con uno inminente. Donde la regla mecánica daría Alto pero el daño real está acotado, lo bajé a Medio y lo justifico.

**Nota sobre el nombre del entregable.** El skill genera `risk-matrix.md`; este archivo es `risk-assessment.md` por petición expresa y conserva el formato del skill (resumen, detalle, plan de mitigación Alto) más lo pedido.

---

## 1. Veredicto: qué falla primero en una demo real

Ordenado por probabilidad × visibilidad ante el evaluador.

1. **Con la configuración tal cual está en el repo, la compra en la plaza no funciona y la IA está apagada en AWS. Es determinista, no probabilístico.** [V]
   - `infra/cdk.json:21` y `infra/bin/app.ts:38` fijan `marketApiBaseUrl = https://recruitment.alegra.com`. El gateway agrega `/buy?ingredient=` (`alegra-market.gateway.ts:91`). El contrato documentado de la plaza es `/api/farmers-market/buy` (`.github/requirements/free-lunch-journey.md:50`). El default correcto vive en `services/market/src/config/env.ts:33`, pero lo pisa el valor de infra. El test del gateway usa `https://market.test/`, así que no lo detecta (R-01).
   - `infra/lib/services-stack.ts:198,205` inyecta `GEMINI_API_KEY_PARAMETER` y `ORDERS_API_BASE_URL`; `ai-insights` lee `GEMINI_API_KEY_PARAM` y `DASHBOARD_API_URL` (`services/ai-insights/src/config/env.ts:15,22`). Resultado: `configError = MISCONFIGURED` y todo `/ai/*` responde 503. La degradación elegante funciona tan bien que el dashboard se ve sano con la IA muerta (R-05).
   - Consecuencia práctica: la bodega arranca con 50 unidades en total, así que cualquier pedido de más de ~12 platos se queda en "Comprando en la plaza" para siempre. Y como el plato nunca falla (RN-08), no hay alarma ni estado terminal.
   - **Es lo primero que haría un smoke test desplegado, y ese smoke test no existe** (CI no despliega ni prueba nada: `.github/workflows/ci.yml`).

2. **Si se corrige lo anterior, la ráfaga de 500 platos es el siguiente punto de falla.** [I]
   - `TransactionConflict` sin manejar: la reserva se relanza cruda, SQS la reentrega a los ~180 s, y a la tercera recepción el plato va a la DLQ. Un plato en DLQ significa un pedido que nunca llega a 500/500 (R-02).
   - Encima, el reintento por falta de stock no tiene backoff después del segundo intento (R-03): amplifica la contención y el costo. Los dos riesgos se refuerzan.
   - Un pedido de 10–50 platos tiene mucha menos contención y probablemente pasa. El pedido de 500 es justo el que el enunciado pide demostrar.

3. **El `POST /admin/reset` no sirve como recuperación.** [V]
   - Si el evaluador resetea porque algo se atascó, los platos atascados son exactamente los huérfanos que reset no toca: siguen girando, compiten por el stock del siguiente pedido y aparecen en "en preparación" (R-06).

4. **Un pedido que queda en 499/500 sin explicación.** [I]
   - `DeliverDish` marca el plato como entregado y después publica. Si el publish falla, el reintento ve el plato ya entregado, no hace nada y `DishDelivered` se pierde sin dejar rastro (R-04).

**Lo que sí está bien y conviene decirlo:** el invariante central (inventario nunca negativo, reserva todo-o-nada) está bien construido en `dynamo-inventory.repository.ts:56-109`: una `TransactWriteItems` con `ConditionExpression quantity >= :needed` por ítem. La idempotencia de reserva (`ReservationAlreadyExists`) está bien resuelta. El riesgo no está en el diseño del invariante, sino en lo que ocurre alrededor cuando la contención o la red no cooperan.

---

## 2. ¿Qué tienen en común los tres bugs, y hay más?

### El patrón

Los tres son el mismo error: **el código modela la frontera entre dos pasos (o dos sistemas) como si solo tuviera dos resultados, todo bien o todo mal, y no modela el estado intermedio.**

| Bug | Los dos extremos que sí se modelaron | El intermedio que no |
|---|---|---|
| 1. Market no compraba con stock parcial | Stock 0 · stock suficiente | Stock parcial (1 de 2): la decisión "ya está cubierto" se tomaba con el faltante, sin el total |
| 2. Timeouts sin reintento | La plaza responde 200 · la plaza responde 5xx/429 | La plaza no responde: sin respuesta no hay `status` que clasificar |
| 3. Pedido fantasma | `create` y `publish` ambos bien · `create` falla | `create` bien, `publish` mal: queda a medias |

Los **dobles de test compartían la misma ceguera**: un stock fake que solo era 0 o suficiente, un `fetch` mock que solo devolvía respuestas y un bus en memoria que nunca fallaba a mitad. Los bugs aparecieron cuando alguien escribió *el caso intermedio*, no antes.

**Corolario operativo, cuatro olores para buscar el patrón:**
(a) dos efectos consecutivos con reintento de por medio;
(b) un `catch` o `isRetryable` que clasifica por tipo de error conocido;
(c) una decisión tomada sobre un valor derivado en vez del total;
(d) un test double que aplica el efecto de forma síncrona, haciendo cierta una suposición que producción no cumple.

### Sí, hay más instancias que nadie había mirado

| # | Dónde | Qué pasa a medias | Se parece al bug | Riesgo |
|---|---|---|---|---|
| 1 | `deliver-dish.use-case.ts:34-74` | `UpdateItem`→PREPARING, `UpdateItem`→DELIVERED, y luego `publish`. Si el publish falla, el reintento no ejecuta nada (la guarda de estado rechaza) y `DishDelivered` se pierde | 3 | R-04 |
| 2 | `dynamo-inventory.repository.ts:97-108` | Clasifica solo `ConditionalCheckFailed`. Cualquier otra razón de cancelación se relanza cruda | 2 | R-02 |
| 3 | `sqs-consumer.ts:94-129` | La clave de idempotencia se reclama antes del efecto y se libera solo si el efecto *lanza*. Un kill duro (timeout de Lambda) deja la clave tomada sin efecto: la reentrega se descarta como duplicada | 2 y 3 | R-07 |
| 4 | `record-dish-outcome.use-case.ts:21-35` | `ADD` del contador y luego `updateStatus`. Si el segundo falla, el reintento vuelve a hacer `ADD` y el conteo se duplica | 3 | R-08 |
| 5 | `purchase-shortfall.use-case.ts:85-101` | Se compra en la plaza (efecto externo irreversible), se registra y luego se publica `IngredientsPurchased`. Si el publish falla, el reintento compra de nuevo | 3 | R-08 |
| 6 | `create-dishes.use-case.ts:50-68` + `dynamo-dish.repository.ts:26-46` | `BatchWrite` de `PutRequest` (sobrescribe, sin condición) y luego `publishAll` en lotes de 10. Un fallo en el lote k deja k-1 publicados; el reintento sobrescribe platos ya avanzados con otra receta aleatoria | 3 | R-08 |
| 7 | `purchase-shortfall.test.ts:20-21` (`h.reader.syncFrom(h.bus)`) | El test aplica la compra al stock antes del siguiente mensaje. En producción el restock viaja por SNS→SQS→Lambda, así que el reread puede ver stock viejo | 1 y (d) | R-09 |
| 8 | `create-order.use-case.ts:71-103` | La compensación del bug 3 borra el pedido si el publish lanza. Si el publish *sí salió* pero el cliente falló (timeout tras aceptar), se borra un pedido cuyo `OrderPlaced` ya está en vuelo: platos huérfanos | 3 (inverso) | R-15 |
| 9 | `reset-demo.use-case.ts:23-29` | Borra pedidos y repone inventario, pero no `dishes` ni `purchases` (otros servicios). Efecto repartido en 3 servicios, completado en 2 | 3 | R-06 |
| 10 | `alegra-market.gateway.ts:119` | `response.json()` sobre un 200 con cuerpo no-JSON lanza `SyntaxError`, que no es `TransportError` ni `TypeError`: cero reintentos | 2 | R-19 |

Hay además una **segunda familia, distinta pero con la misma raíz de "cada lado probado contra su propio fixture"**: las **costuras de configuración** entre piezas que nunca se ejercitan juntas (URL de la plaza, nombres de variables de IA, `USE_MOCK` por defecto, `alertEmail` placeholder). Ningún test las cruza porque no existe ningún test de integración, humo o carga: `grep` de `testcontainers|dynamodb-local|localstack|k6` en `package.json` y workflows da cero resultados, y `load/` no existe. PLANNING §8 prometía las tres cosas.

---

## 3. Auditoría de R1..R9 de `PLANNING.md` §8 contra el código

| # | Riesgo (planeado) | Sev. plan | Lo que el código realmente hace | Veredicto | Riesgos ligados |
|---|---|---|---|---|---|
| R1 | Inventario negativo bajo concurrencia | Alta | `ConditionExpression quantity >= :needed` por ítem dentro de `TransactWriteItems` [V]. `reseedInventory` hace `SET` incondicional pero a 5; `restock` y `compensate` suman con `ADD`. El invariante se sostiene | **Se sostiene.** Residual bajo; lo no verificado es contra DynamoDB real (los tests usan doble en memoria y `send` mockeado) | R-02 (lo que rodea al invariante) |
| R2 | Sobrecompra en la plaza | Alta | Single-flight por `MessageGroupId = ingredient` + reread consistente (`ConsistentRead: true`) [V]. Pero el reread asume que la compra anterior ya se reflejó en el stock; el restock es asíncrono y pasa por otra cola [V] | **Parcial.** El control existe, su premisa no se cumple. Daño acotado (ver R-09) | R-09 |
| R3 | La plaza cae o devuelve 0 siempre | Alta | Plato espera, no falla [V]; breaker de módulo [V]; reintentos de transporte ya cubren timeout y red [V]. Pero el "backoff exponencial" solo se aplica al primer reintento: desde el 2.º se republica sin demora [V] | **Parcial.** El plato no falla, pero con la plaza caída el sistema gira sin freno | R-01, R-03, R-07 |
| R4 | Evento procesado dos veces | Alta | Claim `attribute_not_exists` antes del efecto [V]. Protege contra la *entrega duplicada*. No protege contra *reintento tras efecto parcial* (claim liberado tras fallo) ni contra el kill duro (claim queda tomado, efecto perdido) [V] | **Parcial.** Cubre un caso de dos. El inverso (perder en vez de duplicar) no está contemplado | R-07, R-08 |
| R5 | Arranque en frío degrada la UX | Media | Flujo asíncrono, el usuario no espera [V]. No hay medición de p95 de cold start [V] | **Se sostiene** por diseño; sin dato empírico | — |
| R6 | Deadlock por reserva parcial | Alta | `TransactWriteItems` elimina el deadlock [V]. Lo reemplaza un problema distinto: la contención sobre las mismas 10 filas produce `TransactionConflict` [I] | **Se sostiene y se transforma.** El deadlock desaparece; aparece la contención | R-02 |
| R7 | La IA inventa datos | Media | Criticidad calculada, no generada (`bottleneck.domain.test.ts`) [V]. Pero en AWS la IA no arranca por nombres de env distintos | **Se sostiene en diseño, no en despliegue** | R-05, R-20 |
| R8 | Costo inesperado en AWS | Media | Budget USD 1 + retención 7 d + lista de servicios prohibidos + `reservedConcurrency` [V]. El email del budget es un placeholder que pasa la validación; el budget solo avisa, no frena; el costo base de SQS ya roza el umbral | **Subestimado.** Sube a Medio con tres hallazgos nuevos | R-03, R-10 |
| R9 | Límite del free tier de Gemini | Baja | Degradación a 503 limpio, caché 60 s en memoria por contenedor [V] | **Se sostiene.** El caché no se comparte entre contenedores (hasta 5), irrelevante a este volumen | R-20 |

**Ausentes de §8 y necesarios:** configuración de despliegue (R-01, R-05, R-14), amplificación por reintento sin backoff (R-03), efectos parciales (R-04, R-08, R-15), reset (R-06), exposición pública (R-11).

---

## 4. Matriz de riesgos actualizada

### Resumen

**Total: 20 | Alto (A): 6 | Medio (S): 9 | Bajo (D): 5**

### Detalle

Prob. = probabilidad en una demo con un pedido de 500 platos. Ex-R# indica a qué riesgo de PLANNING §8 sustituye o refina.

| ID | HU / Criterio | Descripción | Factores ASD | Prob. | Nivel | Testing | Evid. |
|---|---|---|---|---|---|---|---|
| R-01 | HU-02 · CRIT-2.2/2.3/2.4 · ex-R3 | La URL de la plaza en infra no coincide con el contrato documentado: toda compra falla | Integración externa | **Alta** (determinista) | **A** | Obligatorio | [V] |
| R-02 | HU-02 · CRIT-2.5/2.6 · ex-R1/R6 | `TransactionConflict` no se traduce: reserva y restock fallan bajo contención, con 180 s de espera por intento y DLQ a la 3.ª recepción | Concurrencia sobre el invariante central; no reproducible con el doble en memoria | **Alta** en ráfaga de 500 | **A** | Obligatorio | [V] código / [I] frecuencia |
| R-03 | HU-02 · CRIT-2.3/2.7 · ex-R3/R8 | Reintento sin backoff desde el 2.º intento (FIFO no admite delay por mensaje): bucle caliente con amplificación de eventos y costo sin tope | Integración externa; operación con efecto de costo; SLA del propio spec (CRIT-2.3 pide backoff exponencial) | **Alta** (amplificación) · infinita si la plaza falla | **A** | Obligatorio | [V] código / [I] magnitud |
| R-04 | HU-02 · CRIT-2.1 · RN-11 | `DishDelivered` se pierde si el publish falla tras marcar DELIVERED; el reintento es no-op. Pedido atascado sin alarma ni DLQ | Pérdida silenciosa de pedido (RN-11); misma clase que el bug 3 | **Media** por ráfaga (baja por evento, ×500) | **A** | Obligatorio | [V] |
| R-05 | HU-04 · CRIT-4.1..4.5 | `ai-insights` en AWS siempre responde 503 por nombres de variable distintos entre infra y servicio | Integración externa (Gemini/SSM); entregable del DoD "IA funcional en el despliegue" | **Alta** (determinista) | **A** | Obligatorio | [V] |
| R-06 | HU-01/03 · RN-01/RN-10 · known | `POST /admin/reset` deja platos huérfanos no terminales que siguen girando, consumen stock del siguiente pedido y contaminan "en preparación" | Operación destructiva sin rollback; efecto repartido entre servicios | **Media-Alta** (se usa justo cuando algo se atasca) | **A** | Obligatorio | [V] |
| R-07 | HU-02 · RN-11/RN-13 · ex-R4 | Idempotencia reclamada antes del efecto y sin lease: un timeout de Lambda descarta el evento en silencio. En market, 2 compras lentas en un lote exceden los 30 s | Lógica de concurrencia compleja; integración externa lenta | **Media** si la plaza está lenta (CRIT-2.4) | **S** | Recomendado | [V] aritmética / [I] frecuencia |
| R-08 | HU-01/02 · RN-13 | Efectos a medias con reintento no idempotente: contadores de `orders` se duplican, `market` recompra, `kitchen` sobrescribe platos avanzados | Lógica compleja; código nuevo sin historial | **Baja** por evento | **S** | Recomendado | [V] |
| R-09 | HU-02 · CRIT-2.7 · ex-R2 | El single-flight asume leer su propia escritura, pero el restock es asíncrono: 1–2 compras extra por ola, y el test lo oculta | Integración externa. La regla mecánica daría A; el daño está acotado y es por exceso, no por faltante: **Medio** | **Media** | **S** | Recomendado | [V] premisa / [I] cuánto |
| R-10 | DoD "costo USD 0.00" · ex-R8 | El objetivo de costo cero no se sostiene: SQS idle ≈ USD 0.80/mes, DynamoDB on-demand sin cuota gratuita de requests (verificar), budget solo avisa, email placeholder | SLA/objetivo contractual del entregable | **Alta** (idle) · **Media** (resto) | **S** | Recomendado | [V] |
| R-11 | HU-01 | API pública sin autenticación ni throttle: `POST /orders` hasta 500 y `POST /admin/reset` accesibles a cualquiera que tenga la URL | Autenticación/autorización (la regla daría A, pero el spec declara "Auth: no" y no hay datos personales) | **Baja** | **S** | Recomendado | [V] |
| R-12 | HU-02 · ADR-0005 | `DishFailed` nunca se publica: compensación, `failedCount` y `PARTIALLY_FAILED` son código muerto; un pedido no puede terminar si un ingrediente no aparece nunca | Lógica de negocio compleja; desviación respecto del ADR | **Baja** (la plaza suele vender) | **S** | Recomendado | [V] |
| R-13 | transversal · known | Sin cobertura: consumers de `kitchen` y `orders`, repos Dynamo de `orders`/`kitchen`/`market`, adaptadores Gemini y SSM, y además `DynamoIdempotencyStore`, `SnsFifoEventBus`, `SqsFifoEventBus`, `SqsVisibilityRetryScheduler` | Código nuevo sin historial | n/a | **S** | Recomendado; ver §6 | [V] |
| R-14 | HU-03 · CRIT-3.1 | Si `NEXT_PUBLIC_API_URL` no está definida en el build, el dashboard corre en modo simulación (con banner) | Despliegue; el banner mitiga | **Media** | **S** | Recomendado | [V] |
| R-15 | HU-01 · CRIT-1.3 | La compensación de `create-order` puede borrar un pedido cuyo `OrderPlaced` sí salió: platos huérfanos | Lógica compleja | **Baja** | **S** | Recomendado | [V] |
| R-16 | HU-03 | `deleteAll` del reset ignora `UnprocessedItems` de `BatchWrite` y cuenta como borrado lo no procesado | Función administrativa | Baja | **D** | Opcional | [V] |
| R-17 | RN-10 | Registros `reserve#<dishId>` se acumulan en `inventory` sin TTL (hasta 500 por pedido) | Interno | Baja | **D** | Opcional | [V] |
| R-18 | HU-03 | `attempts` del plato sube una sola vez: `PURCHASING` nunca vuelve a `AWAITING_INGREDIENTS` aunque el spec dibuja `⇄` | Cosmético | Alta, impacto nulo | **D** | Opcional | [V] |
| R-19 | CRIT-2.4 | Un 200 con cuerpo no-JSON lanza `SyntaxError`, que `isRetryableFailure` no reconoce: un solo intento | Integración externa, caso raro | Baja | **D** | Opcional | [V] |
| R-20 | HU-04 · ex-R7/R9 | Infra fija `GEMINI_MODEL=gemini-2.0-flash`, que pisa el default `gemini-2.5-flash` del servicio; verificar que el modelo siga vigente. Caché por contenedor | Integración externa, con degradación cubierta | Baja | **D** | Opcional | [V] |

---

## 5. Plan de mitigación — riesgos Alto

Todos los Alto bloquean el release. Cada uno indica qué lo mitiga hoy, qué falta y cómo se verificaría.

### R-01 · URL de la plaza mal compuesta

- **Mitiga hoy:** el default de `services/market/src/config/env.ts:33` es correcto. El gateway tiene timeout, reintentos y breaker. Nada de eso importa si la URL base está mal.
- **Qué falta:**
  1. Fijar `marketApiBaseUrl` en `infra/cdk.json`, `infra/bin/app.ts` y `docker-compose.yml:167` a `https://recruitment.alegra.com/api/farmers-market`.
  2. Un guard de arranque en `loadMarketEnv` (la URL debe terminar en `/api/farmers-market`) para que un valor mal puesto falle al cargar, no en cada compra.
  3. Un smoke post-despliegue que haga una compra real.
- **Cómo se verificaría:** `curl "<MARKET_API_BASE_URL>/buy?ingredient=tomato"` devuelve `200 {"quantitySold": n}`. Test de configuración que sintetiza el CDK, extrae `MARKET_API_BASE_URL` y comprueba que `${base}/buy?ingredient=x` coincide con el patrón del contrato REQ-001. Smoke: un pedido de 20 platos desplegado llega a `COMPLETED`.
- **Reservas:** no probé la URL contra la plaza real; la afirmación es que la URL compuesta no coincide con el contrato que el propio proyecto documentó como verificado el 2026-10-09.
- **Bloqueante:** sí.

### R-02 · `TransactionConflict` sin manejar

- **Mitiga hoy:**
  - El consumer libera la clave y SQS reentrega.
  - Existe un test de caracterización (`dynamo-inventory.repository.test.ts:177`) que fija el comportamiento actual como decisión consciente.
  - Alarma de DLQ con umbral > 0.
- **Por qué es más grave de lo que parece [I]:** por diseño (RN-08) la falta de stock nunca lleva a la DLQ, así que **las excepciones técnicas son el único camino por el que un plato se pierde**, y esta es la más probable. El detalle:
  - `reasons[i].Code === 'TransactionConflict'` hace que `deriveMissing` devuelva `[]` y la línea `if (missing.length === 0) throw error` relance la excepción.
  - Al lanzar, el consumer no programa backoff: el mensaje vuelve a los ~180 s (la visibilidad de la cola es 6 × 30 s, `messaging-stack.ts:65`).
  - Tres recepciones fallidas llevan el mensaje a la DLQ, unos 6 minutos después (`maxReceiveCount: 3`).
  - Hasta 20 invocaciones concurrentes de `warehouse` (`maxConcurrency: 20`) transaccionan sobre las mismas 10 filas, y cada receta toca 3–5.
- **Dos extensiones no mencionadas:**
  - `restock` es un `UpdateItem` fuera de transacción sobre las mismas filas: puede rebotar por conflicto con una transacción en curso. Si falla tres veces, `IngredientsPurchased` termina en la DLQ y **las unidades ya pagadas a la plaza no entran a la bodega**. (El SDK puede absorber parte de estos errores con sus reintentos por defecto: verificar.)
  - `compensate` (`dynamo-inventory.repository.ts:169`) captura cualquier `TransactionCanceledException` y devuelve `[]`, o sea trata un conflicto como "otro consumer ya compensó". Hoy es código muerto (R-12), pero esconde el mismo bug.
- **Qué falta:**
  1. Traducir `TransactionConflict` a un resultado de dominio reintentable (p. ej. `ContentionError`).
  2. Reintentarlo dentro del caso de uso con backoff corto y jitter (decenas de ms) antes de salir del consumer. Si aun así persiste, `retryIn` con delay explícito, no `throw`, para que no consuma `maxReceiveCount` ni espere 180 s.
  3. Aplicar lo mismo a `restock`.
  4. Considerar bajar `maxConcurrency` de `warehouse` o serializar el trabajo por ingrediente para reducir la contención en origen.
- **Cómo se verificaría:**
  - Test de integración contra DynamoDB real (cuenta de desarrollo) o DynamoDB Local: 100 `reserve()` concurrentes sobre las mismas filas, contando códigos de cancelación. **Advertencia:** DynamoDB Local puede serializar y no reproducir el conflicto; si no aparece, no es evidencia de que no ocurra en AWS.
  - Criterio de aceptación: tras el arreglo, 100/100 reservas terminan (o esperan stock) con 0 mensajes en DLQ e inventario ≥ 0.
  - Prueba k6 de 500 platos con la métrica `ApproximateNumberOfMessagesVisible` de las 4 DLQ en 0.
- **Bloqueante:** sí.

### R-03 · Reintento sin backoff desde el 2.º intento (bucle caliente)

- **Mitiga hoy:**
  - El primer reintento sí usa backoff exponencial con jitter por `ChangeMessageVisibility`.
  - La republicación evita la DLQ (RN-08, RN-11).
  - `reservedConcurrency` acota la concurrencia, no el gasto.
  - Existen un budget de USD 1 y una alarma de facturación que avisan por email.
- **El defecto [V]:** `warehouse.consumer.ts:66-77` y `market.consumer.ts:56-71` calculan `delayMs` pero, desde `attempt >= REQUEUE_AFTER_ATTEMPTS` (default 2), republican un mensaje nuevo sin demora. SQS FIFO no admite `DelaySeconds` por mensaje (lo dice el propio `sqs-retry-scheduler.adapter.ts:5`). El test `market.consumer.test.ts:122` fija exactamente este comportamiento ("republishes the shortage after repeated failures"): es decisión consciente, pero nadie midió su costo.
- **Consecuencias [I]:**
  - Un plato sin stock vuelve a evaluarse tan rápido como Lambda+SNS+SQS lo permitan.
  - Cada evaluación fallida publica un `IngredientsShortage` por ingrediente faltante (`reserve-ingredients.use-case.ts:94-120`), que llega a la cola de `market` y también a la de `kitchen` (la suscripción de `kitchen` acepta ese tipo). Con ~490 platos esperando, el tráfico de faltantes crece con el número de platos y con la velocidad del bucle.
  - Con la plaza fallando o con `quantitySold: 0` sostenido, el bucle no termina nunca: `market` vuelve a llamar a la plaza a ritmo de su latencia (0.34–0.68 s por ingrediente), sin que el backoff crezca; con el circuito abierto (30 s) gira sin siquiera llamar.
  - El gasto lo acotan solo `reservedConcurrency` y los límites del free tier; el budget solo avisa.
- **Qué falta:**
  1. Un delay real para la republicación. Una opción es que el mensaje lleve un `notBefore` y el consumer, si aún no toca, haga `retryIn(restante)`, gastando una recepción por ciclo (cabe en `maxReceiveCount: 3`).
  2. Un tope o un estado terminal, hoy `MAX_RESERVE_ATTEMPTS=0` (ilimitado) (ver R-12).
  3. No publicar un `IngredientsShortage` por cada reevaluación del mismo plato, solo en la primera.
  4. Una alarma de invocaciones/min por Lambda.
- **Cómo se verificaría:**
  - Con LocalStack (SQS FIFO real), un plato sin stock y plaza en 0 durante 60 s: contar invocaciones de `warehouse` y mensajes enviados a `market`. Criterio: crece de forma sublineal (backoff), no lineal.
  - En el despliegue, medir `Invocations` de Lambda y `NumberOfMessagesSent` de SQS durante 5 min con un pedido de 100 platos y la plaza respondiendo 0.
  - Las magnitudes de §1 y de esta sección son inferencias; no las medí.
- **Bloqueante:** sí.

### R-04 · `DishDelivered` perdido por estado + publish no atómicos

- **Mitiga hoy:** las transiciones están protegidas por `ConditionExpression`, de modo que una reentrega no produce un segundo `DishDelivered`. Bien para duplicados, mal para pérdidas: esa misma protección convierte el reintento tras un publish fallido en un no-op.
- **El defecto [V]:** `deliver-dish.use-case.ts` hace `RESERVABLE→PREPARING`, `PREPARING→DELIVERED` y luego `publish`. Si el publish lanza, el consumer libera la clave y SQS reentrega; el primer `transition` busca estado `AWAITING_INGREDIENTS`/`PURCHASING` (`dish.entity.ts:31`), no lo encuentra, retorna `false` y el consumer hace `ack`. `DishDelivered` nunca sale, `deliveredCount` nunca llega a `quantity` y no hay DLQ ni alarma. Mismo patrón para un crash entre las dos transiciones: el plato queda en `PREPARING` para siempre.
- **Por qué la probabilidad sube con R-03 [I]:** SNS FIFO tiene límites de rendimiento por topic; un bucle caliente que publica a alta tasa aumenta la chance de un `Throttled` justo en este publish.
- **Qué falta:** el repositorio ya contiene la solución correcta en `warehouse` (`ReservationAlreadyExistsError` → "reservation_replayed" → vuelve a publicar). Aplicar la misma idea:
  1. Si `transition` no encuentra el estado pero el plato ya está `DELIVERED`, republicar `DishDelivered` con un `eventId` determinista derivado de `dishId`, de modo que `orders` lo colapse por idempotencia.
  2. Colapsar las dos transiciones en una sola escritura.
- **Cómo se verificaría:** test unitario con un bus que rechaza el primer `publish`: tras la reentrega, exactamente un `DishDelivered` efectivo y `deliveredCount == 1`. No existe hoy (`deliver-dish.use-case.test.ts` no cubre publish fallido). Prueba de carga: 500 platos terminan en `deliveredCount == 500`.
- **Bloqueante:** sí.

### R-05 · IA sin configuración efectiva en AWS

- **Mitiga hoy:** degradación elegante (503 `AI_UNAVAILABLE` sin tumbar el dashboard), probada en `ai-handlers.test.ts` y `AiBriefingCard.test.tsx`. También funciona como camuflaje: nada se ve roto.
- **Qué falta:**
  1. Alinear nombres. La infra debe inyectar `GEMINI_API_KEY_PARAM` y `DASHBOARD_API_URL`, o el servicio debe leer los nombres de la infra.
  2. Un test que sintetice el CDK y verifique que **cada variable que el servicio exige** (`DASHBOARD_API_URL`, `GEMINI_API_KEY_PARAM`) está presente en el entorno de su Lambda.
  3. Verificar que `gemini-2.0-flash` siga existiendo (R-20).
- **Cómo se verificaría:** `POST <AiApiUrl>/api/v1/ai/briefing` en el despliegue devuelve 200 con un resumen cuyas cifras coinciden con `GET /dashboard` (CRIT-4.1), o un 503 cuya causa en logs no sea `MISCONFIGURED`/`MISSING_API_KEY`.
- **Bloqueante:** sí (el DoD exige "IA funcional en el despliegue").

### R-06 · `POST /admin/reset` y los platos huérfanos

- **Mitiga hoy:**
  - Restaura inventario a 5 por ingrediente y borra pedidos.
  - El permiso de `orders` sobre `inventory` es solo `UpdateItem` (`services-stack.ts:103-109`).
  - Se decidió no darle borrado cruzado a `orders`: es la decisión correcta de mínimo privilegio, pero deja el problema sin resolver.
- **Más grave que "quedan platos viejos" [V/I]:**
  - Un plato huérfano no terminal (`AWAITING_INGREDIENTS`/`PURCHASING`) sigue vivo: `warehouse` lo republica indefinidamente (R-03, `MAX_RESERVE_ATTEMPTS=0`) y **le roba stock al siguiente pedido**.
  - Sigue apareciendo en el bloque "en preparación" (GSI `byStatus`, `dynamo-read-models.ts:68`).
  - Cuando termine, `DishDelivered` llegará a `orders`, que no encuentra el pedido y lo ignora.
  - El caso típico: el evaluador resetea porque algo se atascó. Esos platos atascados son justo los huérfanos.
- **Qué falta:** que el reset llegue a quien es dueño de cada tabla. Dos opciones:
  1. Un evento `DemoReset` que `kitchen` consuma para borrar/cancelar sus platos (la tabla es suya, así que respeta el mínimo privilegio) y `market` para sus compras.
  2. Mientras tanto, documentar y respetar: "no resetear con platos en vuelo; esperar a que drene".
  - Además, el reset debería leer `UnprocessedItems` (R-16).
- **Cómo se verificaría:** escenario de integración: pedido de 50 platos, reset a los 10 s, y a los 60 s comprobar (a) 0 platos no terminales del pedido viejo, (b) inventario = 5 por ingrediente salvo lo consumido por el pedido nuevo, (c) un pedido nuevo de 20 platos llega a `COMPLETED`, (d) la tasa de invocaciones vuelve a reposo.
- **Bloqueante:** sí.

---

## 6. Riesgos Medio y Bajo (resumen accionable)

**Medio (S): recomendado; si se omite, documentarlo.**

| ID | Acción recomendada |
|---|---|
| R-07 | Pasar de "claim/release" a un claim con lease corto (estado `IN_PROGRESS` + `expiresAt` de decenas de segundos; reentrega tras expirar). Para market: procesar de a un mensaje por invocación (`batchSize: 1`) o limitar el tiempo restante antes de cada compra, de modo que dos compras lentas (hasta ~17 s cada una: 3 intentos × 5 s + backoff) no excedan los 30 s. Mitiga hoy que `market` se autocura: mientras el plato siga sin stock, `warehouse` seguirá emitiendo faltantes. Eso es otra razón por la que R-03 enmascara este defecto. |
| R-08 | Hacer idempotente el efecto, no solo la entrega: `orders` debería marcar el `dishId` ya contado (condición en el `ADD`); `market` registrar y publicar con `eventId` determinista; `kitchen` usar `PutRequest` condicional (`attribute_not_exists`) en `createMany`. |
| R-09 | Dos caminos: (a) dejar el restock visible al reread (p. ej. `market` descuenta de un contador local de "compras en vuelo" por ingrediente) o (b) aceptar el exceso acotado y documentarlo. Corregir el test para que modele el retraso: aplicar el restock *después* del siguiente mensaje y ver cuántas compras extra se hacen. Hoy `h.reader.syncFrom` oculta el problema. |
| R-10 | (1) Reemplazar el `alertEmail` de `infra/cdk.json:18` y endurecer la validación de `app.ts:26` para rechazar `example.com`/`CHANGE_ME`. (2) Dejar `eventSourcesEnabled=false` fuera de demos y **recordar encenderlo antes de la presentación** (si queda apagado, nada se procesa). (3) Según la documentación de AWS, las 25 RCU/WCU del Always Free aplican a capacidad aprovisionada y no a tablas on-demand, donde las solicitudes se facturan: verificar en la página de precios vigente y corregir PLANNING §7. Con el polling del dashboard cada 2 s el monto es pequeño, pero la premisa "USD 0.00" no se sostiene al centavo. (4) El costo base de SQS (~USD 0.80) coincide con el umbral de la alerta del 80 % del budget (USD 0.80). |
| R-11 | Un secreto compartido en header para `/admin/reset`, y limitar `quantity` por ventana de tiempo. Hoy la URL viaja en el bundle (`NEXT_PUBLIC_API_URL`) y los handlers devuelven CORS `*`. |
| R-12 | Decidir y documentar: o `DishFailed` es una puerta abierta que nadie usa (entonces dejar claro en ADR-0005 que RN-08 elimina el fallo del plato), o implementar un tope (`MAX_RESERVE_ATTEMPTS` finito, p. ej. N horas) que emita `DishFailed`. Hoy el evaluador que lea ADR-0005 y luego busque quién publica `DishFailed` no lo encontrará. |
| R-13 | Ver tabla de brechas abajo. |
| R-14 | Fallar el build de Vercel si `NEXT_PUBLIC_API_URL` falta y `NEXT_PUBLIC_USE_MOCK` no es `true`. El banner "Modo demostración" ya lo mitiga. |
| R-15 | Si el publish falla de forma indeterminada (timeout tras aceptar), no borrar el pedido: marcarlo y reintentar el publish con el mismo `eventId`/dedupe (SNS FIFO deduplica 5 min). |

**Brechas de cobertura (R-13), confirmadas contra `*/tests/`:**

| Pieza | ¿Tiene test? | Comentario |
|---|---|---|
| Consumer `kitchen` | No | Solo hay tests de casos de uso |
| Consumer `orders` (`dish-outcome.consumer.ts`) | No | Hay test del caso de uso, no del consumer |
| Repos Dynamo de `orders`, `kitchen`, `market` y `DynamoInventoryReader` | No | La transición con `ConditionExpression` de `kitchen` es donde vive la guarda de R-04 |
| Adaptadores Gemini y SSM | No | `ai-handlers.test.ts` usa stub |
| `DynamoIdempotencyStore` | No | **Es el mecanismo de RN-13**: nunca se ejecutó contra DynamoDB, ni siquiera mockeado (solo hay tests con el doble en memoria) |
| `SnsFifoEventBus`, `SqsFifoEventBus`, `SqsVisibilityRetryScheduler` | No | La ruta de producción de todo el bus está sin probar |
| Consumer `market`, repo Dynamo de `warehouse` | Sí (con `send` mockeado) | Cubre la traducción de errores, no la contención real |

Dentro de lo recomendado, **promovería a obligatorios** (porque son la verificación de un Alto) los tests de `DynamoIdempotencyStore`, la transición de `DynamoDishRepository` y un test de humo desplegado.

**Bajo (D): opcional, backlog:** R-16 a R-20 (descritos en la matriz). Ninguno afecta la demo.

---

## 7. Orden de trabajo sugerido antes de la presentación

1. **Smoke test desplegado de 20 platos** (30 min). Habría detectado R-01 y R-05 al instante. Es lo de mayor retorno de todo el documento.
2. Corregir R-01 y R-05 (cambios de una línea cada uno) y volver a pasar el smoke test.
3. R-02: traducir `TransactionConflict` con reintento corto, en `reserve` y `restock`.
4. R-04 y R-03: el primero es un cambio pequeño con el idioma que ya usa `warehouse`; el segundo requiere decisión de diseño.
5. Ráfaga de 500 platos con las 4 DLQ y las invocaciones de Lambda vigiladas. Es la prueba que valida R-02, R-03 y R-04 juntos.
6. R-06: al menos documentar "no resetear con platos en vuelo" y probar el escenario reset a mitad de pedido.
7. R-10: cambiar el email del budget y fijar el estado de `eventSourcesEnabled` el día de la demo.

## 8. Lo que no pude verificar

- No ejecuté la suite ni desplegué: los tests están en verde según me informaron; no lo reconfirmé.
- No llamé a la plaza: desconozco su distribución real de `quantitySold`, que condiciona cuánto dura un pedido de 500 y cuánto pesa R-09.
- Las magnitudes de contención (R-02), amplificación (R-03) y retraso del restock (R-09) son inferencias de la semántica de DynamoDB/SQS/SNS. Los límites exactos de rendimiento de SNS FIFO y el comportamiento por defecto de reintentos del SDK ante `TransactionConflictException` conviene confirmarlos en la documentación vigente antes de citarlos al evaluador.
- No evalué la UI más allá de `lib/env.ts`, `use-dashboard.ts` y `use-create-order.ts`.
