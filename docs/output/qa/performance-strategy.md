# Estrategia de Performance — Free Lunch Journey

| | |
|---|---|
| **Spec** | SPEC-001 `free-lunch-journey` (APPROVED) |
| **Skill** | `/performance-analyzer` (Load, Stress, Spike, Soak con k6) |
| **Scripts** | `load/` (ver §9) |
| **Alcance** | `orders` (API pública), saga completa `kitchen`, `warehouse`, `market`. Se excluye `ai-insights` (§2.3) |

---

## 1. Resumen ejecutivo

1. **El escenario que decide si la demo sobrevive es `burst-500`**: 500 platos sobre 10 filas de inventario con 5 unidades cada una. La demanda es ~2.250 unidades contra un stock de 50, así que ~97 % de los platos pasa por el camino de falta de stock.
2. **Hay un riesgo real y no cubierto, y la prueba está diseñada para detectarlo.** Con `maxConcurrency: 20` en warehouse, hasta 20 `TransactWriteItems` compiten por las mismas 10 filas. DynamoDB cancela las transacciones en conflicto con `TransactionConflict`, no con `ConditionalCheckFailed`. En `dynamo-inventory.repository.ts:98-107`, `reserve()` solo traduce `ConditionalCheckFailed`; para cualquier otra razón ejecuta `throw error`. El consumer (`sqs-consumer.ts:122-127`) libera la clave de idempotencia y marca el mensaje como fallido, **sin** `ChangeMessageVisibility` ni republicación. SQS lo reentrega a los 180 s (6 x 30 s) y cada fallo suma al `maxReceiveCount: 3`. Resultado: platos atascados y mensajes en la DLQ. Detalle y firma de detección en §7.
3. **Variante más grave, misma causa:** `restock()` (`IngredientsPurchased`) tampoco captura el conflicto. Una compra **ya pagada a la plaza** puede acabar en la DLQ y el stock nunca se repone.
4. **La plaza de Alegra jamás recibe carga.** Todo escenario que pueda generar compras exige un stub (`load/market-stub/server.mjs`) y `run.sh` **aborta** si el servicio `market` apunta a `alegra.com` (§3).
5. **Presupuesto:** una pasada completa del perfil AWS cabe en el free tier de Lambda y SQS. Lo que **no** cabe en el presupuesto de USD 1 son los perfiles "de manual" del skill (stress a 400 req/s, soak de 100 VUs): se limitan a local (§6). Además, DynamoDB on-demand **no** es gratis por request (§6.2), contra lo que sugiere `DEPLOYMENT.md`.
6. **Hallazgos colaterales** surgidos al leer el código (no son de carga, pero afectan a la demo): una posible carrera en la idempotencia de `POST /orders` (§7.4 H1), el default de `marketApiBaseUrl` sin el path `/api/farmers-market` (§7.4 H2), y las métricas EMF que promete `ARCHITECTURE.md §7` no existen en el código (§5.3).

> **Honestidad sobre lo verificado.** En esta sesión no tuve shell: los scripts fueron escritos y revisados, **no ejecutados**. Antes de fiarte de un resultado verde, lanza `smoke` en local y confirma que k6 acepta los scripts (k6 >= 0.50). Tampoco pude hacer ejecutables los `.sh`: usa `bash load/run.sh ...` o `chmod +x`.

---

## 2. Contexto y restricciones

### 2.1 Costo cero

Fuente: `docs/DEPLOYMENT.md`. Presupuesto USD 0.00 facturado, alarma de AWS Budget en USD 1.00, un único entorno de producción (sin staging). Consecuencias para las pruebas:

- Las pruebas contra AWS comparten el free tier con la demo. Cada escenario tiene presupuesto explícito (§6).
- Los event sources de SQS se pueden apagar entre demos (`--context eventSourcesEnabled=false`). **Regla:** encenderlos solo durante la ventana de prueba y apagarlos después.
- `reservedConcurrency` por función (orders 20, kitchen 10, warehouse 20, market 10, ai-insights 5) acota el daño de una prueba descontrolada **y** define el punto de quiebre del stress.

### 2.2 Plaza de mercado = sistema de terceros

`recruitment.alegra.com/api/farmers-market/buy` no es nuestro. Un `burst-500` genera cientos de llamadas (ver §7.1: ~700-1.000 con el stub por defecto). Eso es abuso de un servicio ajeno aunque el sistema "resista". Principio de la estrategia: **la carga se aplica a nuestro sistema, la plaza se sustituye**.

### 2.3 Fuera de alcance

- `POST /api/v1/ai/briefing` y `/ai/chat`: dependen de la cuota gratuita de Gemini (otro tercero). CRITERIO-4.1 (< 10 s, caché 60 s) se verifica con una sola llamada en el smoke funcional, no con carga.
- Despliegue del frontend en Vercel.

---

## 3. Aislamiento de la plaza

### 3.1 Qué escenarios pueden tocar la API real

| Escenario | ¿Puede llamar a la plaza real? | Regla |
|---|---|---|
| `smoke`, `load`, `stress`, `spike`, `soak`, `burst-500` | **JAMÁS** | Exigen `MARKET_MODE=stub` (k6 aborta si no) y `run.sh` verifica el entorno real del servicio `market` |
| `market-contract-check` | **Sí, y es el único** | Máx. 10 peticiones (6 por defecto), secuenciales, 3 s entre ellas, consentimiento explícito, nunca desde CI ni `run.sh`. Se ejecuta **una vez** para calibrar el stub |
| Cualquier prueba con `MARKET_MODE` distinto de `stub` | Prohibido | |

Dos capas de defensa, porque k6 no puede ver el entorno de `market`:

1. **Declarativa (k6):** `requireStubMode()` aborta en `setup()` si falta `MARKET_MODE=stub`.
2. **Verificada (`run.sh`, paso 1):** lee `MARKET_API_BASE_URL` del contenedor local (`docker inspect`) o de la Lambda (`aws lambda get-function-configuration`) y **aborta con código 2** si contiene `alegra.com` o si no puede leerlo. Sin verificación no hay carga.

### 3.2 El stub (`load/market-stub/server.mjs`)

Sin dependencias (`node:http`). Reproduce `GET /buy?ingredient=x -> 200 {"quantitySold": n}` (acepta también el prefijo `/api/farmers-market`). Configurable por entorno y en caliente (`POST /__config`):

| Variable | Defecto | Qué modela |
|---|---|---|
| `STUB_LATENCY_MIN_MS` / `MAX_MS` | 340 / 680 | Latencia observada de la plaza real (comentario de `alegra-market.gateway.ts`) |
| `STUB_PLAZA_STOCK` | 1000 | Existencias de la plaza por ingrediente; agotadas => `quantitySold: 0` |
| `STUB_MAX_SALE` | 5 | `quantitySold` aleatorio en 1..N |
| `STUB_ZERO_RATE` | 0.15 | Probabilidad de `quantitySold: 0` (RN-08, CRITERIO-2.3) |
| `STUB_ERROR_RATE` | 0 | Probabilidad de 503 (CRITERIO-2.4, circuit breaker) |

Además **mide**: `GET /__stats` devuelve llamadas por ingrediente y `maxConcurrentPerIngredient`. Si el single-flight por `MessageGroupId` funciona (CRITERIO-2.7), ese máximo es **1**; `burst-500` lo convierte en threshold (`single_flight_violations`). Esto vale solo en el stub local: en Lambda cada contenedor tiene su propio estado.

> **Calibración pendiente.** La distribución real de `quantitySold` de la plaza no está documentada en el repo (solo la latencia 0,34-0,68 s). Los valores por defecto de `STUB_MAX_SALE` y `STUB_ZERO_RATE` son supuestos. Un `market-contract-check` (<= 10 llamadas) los ajusta.

### 3.3 Cableado local

```bash
# 1. Levantar el stub en la red de compose
docker run -d --name market-stub --network free-lunch_free-lunch -p 4010:4010 \
  -v "$PWD/load/market-stub":/app:ro node:22-alpine node /app/server.mjs

# 2. Apuntar market al stub y levantar el sistema
MARKET_API_BASE_URL=http://market-stub:4010 docker compose up -d

# 3. Verificar (esto es lo que hace el preflight de run.sh)
docker inspect free-lunch-market --format '{{range .Config.Env}}{{println .}}{{end}}' | grep MARKET_API
```

El gateway construye `${MARKET_API_BASE_URL}/buy`, así que el stub sirve `/buy` en su raíz.

### 3.4 Cableado en AWS

`infra/bin/app.ts` ya expone `--context marketApiBaseUrl=...`, por lo que **no hace falta tocar `infra/`**. El stub se despliega como una Lambda aparte, efímera, fuera del CDK del sistema:

```bash
cd load/market-stub && cp server.mjs index.mjs && zip stub.zip index.mjs   # handler: index.handler
aws lambda create-function --function-name free-lunch-market-stub \
  --runtime nodejs22.x --architectures arm64 --handler index.handler \
  --zip-file fileb://stub.zip --timeout 10 --memory-size 128 \
  --role <ARN de un rol con AWSLambdaBasicExecutionRole>
aws lambda create-function-url-config --function-name free-lunch-market-stub --auth-type NONE
# Las Function URL públicas requieren ambos permisos (verifica en la doc vigente de Lambda):
aws lambda add-permission --function-name free-lunch-market-stub --statement-id url \
  --action lambda:InvokeFunctionUrl --principal '*' --function-url-auth-type NONE
aws lambda add-permission --function-name free-lunch-market-stub --statement-id invoke \
  --action lambda:InvokeFunction --principal '*'
aws logs put-retention-policy --log-group-name /aws/lambda/free-lunch-market-stub --retention-in-days 7

# Apuntar market al stub (solo durante la ventana de prueba)
cdk deploy --context marketApiBaseUrl=https://<id>.lambda-url.us-east-1.on.aws \
           --context eventSourcesEnabled=true
```

Al terminar: `cdk deploy --context eventSourcesEnabled=false` (restaura el default de `marketApiBaseUrl`) y `aws lambda delete-function --function-name free-lunch-market-stub`. La URL del stub es pública: no la dejes viva. **Comprueba la cuota de concurrencia de la cuenta** (Service Quotas): la suma de `reservedConcurrency` del sistema es 65 y las cuentas nuevas pueden tener un límite de 10.

---

## 4. SLAs y umbrales

Principio: cada umbral cita su fuente. Lo que no tiene fuente se marca **propuesto** y se justifica; no se presenta como requisito.

| ID | Métrica | Umbral (gate) | Fuente | Dónde se aplica |
|---|---|---|---|---|
| S1 | `POST /orders` -> 202, latencia | **p95 < 500 ms** | CRITERIO-1.1 + PLANNING §8 | smoke, load, spike, soak, burst, canario de stress (relajado a p95 < 1000 ms, "mínimo aceptable" del skill) |
| S1b | Misma petición, lectura literal de la spec ("en menos de 500 ms") | cada respuesta < 500 ms | CRITERIO-1.1 | `burst-500` (1 sola muestra en `SHAPE=single`: p95 equivale al máximo) y `check` en smoke |
| S2 | Errores en ingreso | 0 en burst; < 1 % en el resto | CoE (< 1 %) y spec | `http_req_failed{ep:create_order}` |
| S3 | Inventario negativo | **0 observaciones** | CRITERIO-2.5, RN-06, PLANNING §8 | muestreo de `GET /inventory` en cada sondeo |
| S4 | Platos perdidos (`quantity - delivered - failed`) | **0** | PLANNING §8, RN-11 | `dishes_lost` |
| S5 | Platos `FAILED` por falta de stock | **0** | CRITERIO-2.3, RN-08 | `dishes_failed` |
| S6 | Mensajes en DLQ | **0** | RN-11; alarma "DLQ > 0" de ARCHITECTURE §7 | `run.sh` paso 5 (lado del sistema) |
| S7 | Compras concurrentes por ingrediente | **<= 1** | CRITERIO-2.7 | stub `maxConcurrentPerIngredient` |
| S8 | Órdenes por `Idempotency-Key` | **exactamente 1** | CRITERIO-1.3 | `idempotency_violations` (spike) |
| S9 | 5xx bajo estrés | < 1 % (se **toleran** 429) | CoE; diseño de `reservedConcurrency` | `status_5xx` (stress, con `abortOnFail`) |
| S10 | `GET /dashboard` | p95 < 800 ms | **Propuesto.** El frontend refresca cada 2 s (CRITERIO-3.2): por encima de 800 ms el gerente ve datos con más de un ciclo de retraso | load, spike (base y recuperación), soak |
| S11 | `GET /dashboard` durante el pico | p95 < 2000 ms | **Propuesto** (degradación aceptable, sin 5xx) | spike, fase `peak` |
| S12 | Tiempo hasta pedido terminal | máx < 600 s | **Propuesto.** La spec no fija SLA de extremo a extremo | `order_completion_ms` (`DRAIN_BUDGET_S`) |
| S13 | Deriva en soak | p95 `late` <= 1,5 x p95 `early` | **Propuesto** | `run.sh` (jq, informativo) + thresholds por fase (S10) |
| S14 | Sin progreso (stall) | 0 ventanas de 240 s sin progreso con platos pendientes | **Propuesto**; es el detector de DLQ por `TransactionConflict` | `stalls` |

**Deliberadamente no hay umbral de TPS.** El skill sugiere `http_reqs rate > 100`, pero ni la spec ni PLANNING fijan un rendimiento objetivo, y la carga real es de decenas de req/s (cada dashboard abierto = 0,5 req/s). Imponer 100 TPS inventaría un requisito. La capacidad se **mide** en stress (punto de quiebre), no se exige.

**Sobre el p95 vs. "cada respuesta".** CRITERIO-1.1 dice "responde 202 en menos de 500 ms"; PLANNING §8 dice "p95 de ingreso < 500 ms". Se usa p95 como gate (tolera un cold start aislado) y se reporta el máximo; el smoke y el burst además comprueban que cada respuesta de la ráfaga sea < 500 ms con contenedores precalentados.

**Calentamiento.** Todo escenario precalienta Lambda con peticiones inválidas (`quantity: 0` -> 400, sin persistir ni publicar), de modo que el cold start no contamina S1. El cold start se mide aparte en `spike`.

---

## 5. Observabilidad del lado del sistema

k6 mide lo que ve el cliente. Los defectos de esta arquitectura están **detrás** del 202, así que cada ejecución se acompaña de:

### 5.1 Qué mirar y dónde

| Señal | Qué dice | Cómo se obtiene |
|---|---|---|
| **Profundidad de las 4 colas** (visible / en vuelo / retrasados) | Visible alta y sostenida = consumidor sin capacidad. En vuelo con visible 0 = trabajo en curso o mensajes esperando backoff | `load/scripts/observe.sh` -> CSV cada 5 s (15 s en AWS). CloudWatch: `AWS/SQS ApproximateNumberOfMessagesVisible` |
| **Edad del mensaje más antiguo** | Backlog creciente aunque la profundidad parezca estable | `AWS/SQS ApproximateAgeOfOldestMessage` por cola |
| **Profundidad de las 4 DLQ** | Cualquier valor > 0 es un mensaje perdido para el flujo normal | `observe.sh` + paso 5 de `run.sh` (**veredicto**) + alarma ya existente en `observability-stack` |
| **`TransactionConflict`** | La causa raíz del riesgo §7.2 | CloudWatch `AWS/DynamoDB TransactionConflict` (tabla `free-lunch-inventory`); lo imprime `run.sh`. En logs: consulta §5.2-B |
| **`ConditionalCheckFailed` por ingrediente** | Contención de negocio legítima (falta de stock) | **No existe como métrica** (§5.3). Se deriva del log `ingredients_shortage`: consulta §5.2-A |
| **Throttling de Lambda** | `reservedConcurrency` alcanzado | `AWS/Lambda Throttles` por función (lo imprime `run.sh`). No hay alarma a propósito (DEPLOYMENT: presupuesto de alarmas) |
| **Concurrencia de Lambda** | Cuántas ejecuciones simultáneas vio warehouse (tope 20) | `AWS/Lambda ConcurrentExecutions` (Max) |
| **Errores de Lambda** | Excepciones no controladas | `AWS/Lambda Errors`; alarma existente > 5 en 5 min |
| **Latencia de la plaza** | Salud del single-flight y del timeout de 5 s | Local: stub `/__stats`. AWS: campo `latencyMs` de cada compra: `curl $BASE/api/v1/purchases \| jq '[.items[].latencyMs] \| sort'` (últimas 50) |
| **Consumo real de SQS/DynamoDB** | Verifica las estimaciones de §6 | `AWS/SQS NumberOfMessagesSent/Received/Deleted` por cola; `AWS/DynamoDB ConsumedWriteCapacityUnits/ConsumedReadCapacityUnits` |

### 5.2 Consultas de CloudWatch Logs Insights

Campos del logger: `message`, `level`, `service`, `eventId`, `correlationId` (`json-logger.ts`). Seleccionar los log groups `/aws/lambda/free-lunch-warehouse` y `-market`.

**A. Faltantes por ingrediente** (ConditionalCheckFailed de negocio). Cuenta solo el primer ingrediente de `missing[]`; es una aproximación suficiente para ver el reparto:

```
fields @timestamp
| filter message = "ingredients_shortage"
| stats count() as faltantes by missing.0.ingredient
| sort faltantes desc
```

**B. Conflictos de transacción no manejados (el riesgo §7.2):**

```
fields @timestamp, service, error
| filter message = "event_handler_failed" and error like /TransactionConflict|Transaction cancelled/
| stats count() as fallos by bin(1m), service
```

**C. Mensajes sospechosos de ir a la DLQ** (mismo `eventId` fallando 2+ veces):

```
fields eventId, eventType
| filter message = "event_handler_failed"
| stats count() as fallos by eventId
| filter fallos >= 2
| sort fallos desc
```

**D. Backoff de la plaza y circuit breaker:**

```
filter message in ["market_retry", "shortage_republished", "event_requeued"]
| stats count() by message, bin(1m)
```

### 5.3 Brecha: las métricas EMF no existen

`ARCHITECTURE.md §7` promete métricas CloudWatch EMF (platos por estado, p95 de entrega, `ConditionalCheckFailed` por ingrediente, profundidad de DLQ). Busqué `_aws`, `CloudWatchMetrics`, `Namespace` y `emf` en `packages/platform` y `services/` y **no hay emisión EMF**. Hasta que exista, la observabilidad de negocio se reconstruye desde logs (consultas arriba) y desde las métricas nativas de AWS. Es una brecha de observabilidad, no de carga, pero la prueba la sufre.

---

## 6. Presupuesto por escenario

### 6.1 Reglas de la cuenta

- **Lambda Always Free:** 1 M requests y 400.000 GB-s al mes. Con 512 MB y ~0,1-0,3 s por invocación, el límite práctico es el de requests.
- **SQS:** 1 M requests/mes gratis, pero `DEPLOYMENT.md` ya calculó que el long-polling de 4 colas con los event sources **encendidos 24x7** consume 2,59 M. Es decir: **con los event sources encendidos todo el mes, el free tier de SQS ya está agotado antes de probar nada** y cada request adicional cuesta ~USD 0,50 por millón. Con los event sources apagados, el free tier está intacto, pero la saga no corre. De ahí la regla: encender solo durante la ventana de prueba (~3.600 req/h de polling).
- **Margen de USD 1:** el polling de un mes completo encendido ya cuesta ~USD 0,80 (DEPLOYMENT). Si se deja encendido, quedan ~USD 0,20 para pruebas.

### 6.2 DynamoDB on-demand no es gratis por request

`DEPLOYMENT.md` lista DynamoDB como "USD 0 - 25 GB". El Always Free de DynamoDB cubre **almacenamiento** (25 GB) y capacidad **aprovisionada** (25 RCU/WCU); las tablas on-demand pagan por request desde la primera. Estimación al precio de lista de us-east-1 (**verificar en la página de precios vigente**; orden de magnitud: ~USD 0,6-1,25 por millón de WRU, ~USD 0,13-0,25 por millón de RRU). Es el coste dominante de las pruebas y el que más fácilmente rompe la alarma de USD 1.

### 6.3 Modelo de estimación

Parámetros (supuestos, a contrastar con `NumberOfMessages*` y `ConsumedCapacity` tras la primera ejecución):

- Camino feliz: 3 mensajes por plato (`DishCreated`, `IngredientsReserved`, `DishDelivered`).
- Cada **intento fallido de reserva** publica 1 `IngredientsShortage` por ingrediente faltante (~3,7 de media sobre las 6 recetas) y tanto `dishLifecycle` como `ingredientPurchase` están suscritas a ese evento (`config.ts`): ~7 mensajes por intento fallido, más la republicación del `DishCreated` cuando `attempt >= 2`.
- Backoff 0,5 s -> 30 s: un plato que espera ~2 min hace ~6-9 intentos.
- Coste SQS por mensaje: 1 envío + 1 recepción + 1 borrado = 3 requests (peor caso); con lotes de hasta 10, ~1,5.
- Lecturas del dashboard: ~10-20 RRU por llamada (4 tablas, Query/BatchGet). **Estimación**, verificar con `ConsumedReadCapacityUnits`.

### 6.4 Tabla (perfil AWS por defecto)

| Escenario | Invocaciones Lambda | Requests SQS | DynamoDB | Coste estimado fuera de free tier | ¿Cabe? |
|---|---|---|---|---|---|
| `smoke` | ~25 | ~100 | despreciable | ~0 | Sí |
| `load` (50 VUs, 14 min, 10 pedidos x 10) | ~22-25 k (2-2,5 %) | ~10-12 k | ~270 k RRU + ~30 k WRU | ~USD 0,05 | Sí |
| `stress` (20->150 req/s, 8 min, canario) | ~40 k (4 %) | ~2 k | ~420 k RRU | ~USD 0,06 | Sí, una vez |
| `spike` (5->60 req/s, 120 pedidos de 1 plato) | ~12 k (1,2 %) | ~5-10 k | ~120 k RRU + ~40 k WRU | ~USD 0,04 | Sí |
| `soak` mini (5 VUs, 2 h, 40 pedidos x 5) | ~25-30 k (3 %) | ~30-40 k (incluye observador y polling) | ~270 k RRU + ~50 k WRU | ~USD 0,07 | Sí |
| **`burst-500`** | **~10-28 k (1-3 %)** | **~40-80 k (4-8 %)** | **~60-130 k WRU + RRU de sondeo** | **~USD 0,05-0,15** | **Sí, máx. 2-3 veces al mes** |
| **Pasada completa** | **~110-150 k (~14 %)** | **~100-160 k** | | **~USD 0,3-0,5** | Sí, **una pasada**, con event sources apagados después |

### 6.5 Lo que NO cabe y por qué se restringe a local

| Perfil | Por qué no cabe en AWS |
|---|---|
| Stress del skill (100->400 req/s, 30 min) | ~720 k invocaciones (72 % del free tier de Lambda) y ~7 M RRU en lecturas de dashboard (~USD 1: **rompe la alarma por sí solo**). Además, a >250 req/s se alcanza `reservedConcurrency: 20` y la mayoría serían 429 |
| Soak del skill (100 VUs, 2-4 h) | ~360 k-720 k invocaciones y ~5-11 M RRU |
| Spike del skill (800 VUs) | `reservedConcurrency: 20` lo convierte en un muro de 429: mide el throttle, no el sistema |
| `SHAPE=many` con `INGRESS_CONCURRENCY` > 20 | Throttle esperado (429): es un hallazgo de diseño, no un bug (un solo gerente no hace 50 clics simultáneos) |

Estos perfiles se ejecutan **en local** (`PROFILE=local`, por defecto con `BASE_URL` local). En AWS, `PROFILE=aws` aplica los topes de la tabla anterior.

### 6.6 Procedimiento de contención de costos

1. Antes de empezar: `cdk deploy --context eventSourcesEnabled=true --context marketApiBaseUrl=<stub>`.
2. Ejecutar la suite de una sentada y **apagar los event sources al terminar**.
3. Revisar Cost Explorer (retraso de ~24 h) y `NumberOfMessages*` de CloudWatch para recalibrar este modelo.
4. Si un `burst-500` ya mostró el fallo de §7.2, **no repetirlo en AWS** hasta corregir: cada repetición cuesta y reproduce lo mismo.

---

## 7. El escenario que importa: `burst-500`

### 7.1 Por qué es el escenario crítico

Con 500 platos y 5 unidades por ingrediente (RN-01):

- Receta media = 4,5 unidades -> demanda ~2.250 frente a stock 50: ~97 % de los platos no reserva al primer intento.
- Se cruzan simultáneamente: contención de las 10 filas de `inventory` (warehouse hasta 20 concurrentes), avalancha de `IngredientsShortage` (cola de market con `MessageGroupId = ingredient`, 10 grupos activos), reintentos con backoff, y el límite de 3 recepciones de la DLQ.
- Compras esperadas a la plaza con el stub por defecto (`maxSale=5`, 15 % de ceros, ~2,5 unidades por venta): ~225 unidades por ingrediente / 2,5 = ~90 llamadas por ingrediente, **~700-1.000 en total**. Contra la plaza real serían ~1.000 peticiones en minutos a un servicio ajeno: razón central del stub.
- Con single-flight (1 en vuelo por ingrediente) y ~0,5 s por llamada, el suministro mínimo teórico es ~45-90 s por ingrediente en paralelo. El drenaje esperado en estado sano es de **2-5 min**.

### 7.2 El riesgo: `TransactionConflict` no manejado

**Mecanismo, con referencias al código:**

1. `warehouse` tiene `maxConcurrency: 20` y `reservedConcurrency: 20` (`infra/lib/config.ts`). 500 `DishCreated` con `MessageGroupId = dishId` son 500 grupos: SQS FIFO los entrega **en paralelo**. Hasta 20 invocaciones concurrentes ejecutan `TransactWriteItems` sobre 4-5 filas de entre solo 10.
2. DynamoDB no serializa transacciones solapadas sobre el mismo ítem: cancela una con `TransactionCanceledException` cuya `CancellationReasons` contiene `TransactionConflict`. La reserva (`dynamo-inventory.repository.ts:56-108`) solo reconoce `ConditionalCheckFailed`: `deriveMissing` devuelve `[]` y la línea 106 hace `if (missing.length === 0) throw error`.
3. El runner (`sqs-consumer.ts:122-127`) captura, **libera la clave de idempotencia**, y devuelve el mensaje en `batchItemFailures`. No llama a `ChangeMessageVisibility` ni republica (eso solo lo hace el camino `retryIn` de falta de stock).
4. El mensaje reaparece tras la visibilidad de la cola: 6 x 30 s = **180 s** (`messaging-stack.ts`, `consumerTimeout` de `infra/bin/app.ts`). Cada fallo cuenta contra `maxReceiveCount: 3`. Un mensaje que choca con conflictos en tres recepciones consecutivas llega a la DLQ tras ~9 min.
5. Mientras tanto, la cola es FIFO por grupo, así que para ese plato nada avanza.

**Por qué es probable y no un caso raro:** el diseño concentra a propósito toda la contención en 10 filas, y las tres categorías de escritura la comparten: reservas (`TransactWriteItems`), reposiciones (`UpdateItem ADD`, que **también** es rechazado con `TransactionConflictException` si choca con una transacción en curso sobre el mismo ítem) y compensaciones. Con 20 ejecuciones simultáneas y ~4,7 filas por transacción, la probabilidad de solape en una ventana de decenas de milisegundos es alta. Los tests existentes no pueden verlo: `inventory never goes negative under 100 concurrent reservations` (`reserve-ingredients.use-case.test.ts`) corre sobre un repositorio en memoria con las reservas "entrelazadas", que no modela cancelaciones por conflicto de DynamoDB.

**Tres impactos, de menor a mayor gravedad:**

| # | Dónde | Efecto |
|---|---|---|
| a | `reserve()` en `DishCreated` | Plato atascado en `AWAITING_INGREDIENTS`, mensaje en la DLQ. Viola RN-11 ("ningún pedido se pierde ante fallos transitorios") |
| b | `restock()` en `IngredientsPurchased` | **La compra ya está pagada y registrada como `SUCCESS` en `purchases`, pero el stock nunca se repone.** Los platos esperan eternamente (o hasta que otra compra cubra). Es el peor caso: dinero gastado, stock no actualizado |
| c | `compensate()` (`:167-171`) | Captura **toda** `TransactionCanceledException` y devuelve `[]` asumiendo "otro consumer compensó primero". Un conflicto se interpreta como "ya está hecho": el stock de un plato fallido no se devuelve (fuga silenciosa de inventario) |

**Nota sobre el SDK:** hasta donde sé, el reintento por defecto del AWS SDK v3 no cubre `TransactionConflictException`/`TransactionCanceledException`. Verifícalo en los logs (consulta §5.2-B) antes de asumirlo.

### 7.3 Cómo la prueba lo detecta

Defensa en profundidad: cuatro señales independientes, de modo que un solo falso negativo no oculte el problema.

| Señal | Dónde | Cuándo salta |
|---|---|---|
| `stalls` > 0 | k6 (`burst-500.js`) | 240 s sin que cambie `delivered + failed` con pedidos pendientes. Imprime el **histograma de platos por estado** del primer pedido (`AWAITING_INGREDIENTS` = atascados) |
| `dishes_lost` > 0 y `orders_incomplete_at_end` > 0 | k6 | Al agotar `DRAIN_TIMEOUT_S` (900 s, deliberadamente > 540 s para ver una DLQ tardía) o al cortar por stall |
| **DLQ de `ingredient-reservation` > 0** | `run.sh` paso 5 | Tras esperar a que las colas se asienten (hasta 720 s, porque un mensaje condenado tarda ~9 min en llegar a la DLQ). Imprime una muestra de los mensajes. **Falla la ejecución aunque k6 haya pasado** |
| `TransactionConflict` > 0 y `event_handler_failed` con `TransactionConflict` | CloudWatch / Logs Insights (§5.2-B) | Evidencia de la **causa**, no solo del síntoma |

**Interpretación de resultados:**

| Resultado | Lectura |
|---|---|
| k6 verde, DLQ = 0, `TransactionConflict` = 0 | Sano. (Sospecha: la concurrencia efectiva fue baja; confirma `ConcurrentExecutions` de warehouse cercana a 20) |
| k6 verde, DLQ = 0, `TransactionConflict` > 0 | Hubo conflictos pero los reintentos de SQS los absorbieron dentro de las 3 recepciones. **Suerte, no diseño**: sube la carga o repite |
| `stalls` > 0 y DLQ > 0 | **El riesgo se materializó.** Ver §7.2 y la mitigación |
| DLQ > 0 pero sin `stalls` | Mensajes perdidos que no bloquean progreso (p. ej. `PurchaseFailed`, `DishFailed`): investigar con la muestra de `run.sh` |
| k6 falla por `single_flight_violations` | El `MessageGroupId` por ingrediente no se está respetando: thundering herd contra la plaza |

**Variantes que conviene ejecutar (con reset entre cada una):**

| Variante | Qué aísla |
|---|---|
| `SHAPE=single` (defecto) | Un `OrderPlaced` de 500 platos: ¿cabe el fan-out de 500 `DishCreated` y el `BatchWriteItem` en el timeout de 30 s de kitchen? (Si no, `OrderPlaced` se reentrega y sufre el mismo `maxReceiveCount`.) |
| `SHAPE=many` | 50 pedidos x 10: más paralelismo en `order-progress` y en kitchen |
| `INGRESS_CONCURRENCY=50` | Deliberado: muestra los 429 de `orders` por encima de `reservedConcurrency: 20` (fallará `ingress_throttled`; es el hallazgo) |
| `POST $STUB_URL/__config {"zeroRate":0.9}` | La plaza casi nunca vende: ejercita CRITERIO-2.3, el backoff y la republicación sin que ningún plato acabe en `FAILED` |
| `POST $STUB_URL/__config {"errorRate":0.5}` | CRITERIO-2.4: abre el circuit breaker (3 fallos, 30 s) sin que los mensajes vayan a la DLQ |

**Mitigación recomendada (para el equipo de desarrollo; esta estrategia no modifica código):**

1. En `reserve()`, tratar `CancellationReasons[i].Code === 'TransactionConflict'` como error **reintentable** (p. ej. `ContentionError`) y devolver `retryIn(backoff)` con republicación al alcanzar `REQUEUE_AFTER_ATTEMPTS`, igual que ya se hace con la falta de stock. Un conflicto es contención, no un fallo.
2. En `restock()`, reintentar **en el proceso** (helper `retry` con jitter) ante `TransactionConflictException`: la compra ya está pagada y no puede depender de las 3 recepciones de SQS.
3. En `compensate()`, distinguir "la reserva ya no existe" (`ConditionalCheckFailed` en el `Delete`) de un conflicto.
4. Añadir un test que inyecte `TransactionCanceledException` con razón `TransactionConflict` (no requiere AWS real y es determinista).
5. Opcional: reducir `maxConcurrency` de la cola de reserva a 5-10 (no elimina el conflicto, lo reduce).

> **Limitación local importante.** `docker-compose.yml` configura `EVENT_BUS_DRIVER=kafka` y usa LocalStack: ni el comportamiento de `maxReceiveCount` de SQS ni `TransactionConflict` están garantizados, y las colas SQS que muestrea `observe.sh` podrían no reflejar el tráfico real si el bus local es Kafka. En local, `burst-500` valida lógica e invariantes (inventario, platos perdidos, single-flight); **la prueba concluyente de §7.2 es en AWS**.

### 7.4 Otras hipótesis que la suite verifica

**H1 — Carrera en la idempotencia de `POST /orders` (CRITERIO-1.3 bajo concurrencia).** En `create-order.use-case.ts:54-65`: si dos peticiones con la misma clave llegan casi a la vez, la perdedora reclama sin éxito, busca el pedido (`findById`, luego `findByIdempotencyKey` sobre un GSI de lectura eventual) y, **si el ganador aún no escribió el pedido**, ejecuta `idempotency.release(...)` —liberando la clave del *ganador*— y continúa creando **una segunda orden**. El caso secuencial (doble clic con separación) no lo ve. `spike.js` (`double_click`) lanza 5 POST simultáneos con la misma clave, 120 veces, y falla (`idempotency_violations`) si obtiene más de un `orderId` o más de un 202 por clave. Es una hipótesis derivada de leer el código: la prueba la confirma o la descarta.

**H2 — Default de `marketApiBaseUrl` sin path.** `AlegraMarketGateway` construye `${baseUrl}/buy`. El default de `env.ts` incluye `/api/farmers-market`, pero `docker-compose.yml` (`${MARKET_API_BASE_URL:-https://recruitment.alegra.com}`) y `infra/bin/app.ts` (`'https://recruitment.alegra.com'`) **no**. Si no se sobrescribe, la llamada iría a `https://recruitment.alegra.com/buy`, que según el enunciado no es el endpoint real (`.../api/farmers-market/buy`). Una respuesta 4xx se trata como `MarketUnavailableError` y no se reintenta. No es un asunto de carga, pero **bloquearía la demo real**. Confirmar con un `market-contract-check` (<= 10 llamadas).

**H3 — Chatter de eventos.** Cada intento fallido de reserva emite ~7 mensajes (§6.3). Si el consumo real de SQS en `burst-500` supera el rango estimado, el cuello es el modelo de reintentos, no el tráfico.

---

## 8. Los cuatro tipos de prueba

Todos usan `bash load/run.sh <escenario>`. "Perfil local" es el patrón del skill; "perfil AWS" es el recortado por coste (§6).

### 8.1 Load — carga esperada

| | |
|---|---|
| **Script** | `load/scenarios/load.js` |
| **Objetivo** | Comportamiento bajo la carga normal de la jornada |
| **Pregunta sobre este sistema** | "Con N gerentes mirando el dashboard (refresco 2 s) y pedidos a ritmo normal, ¿se sostiene S1 y el sistema drena sin dejar platos atrás?" |
| **Perfil local** | Rampa 0 -> 100 VUs en 2 min, 15 min sostenido, bajada 2 min (patrón del skill, ~19 min). Cada VU = un dashboard abierto (0,5 req/s => ~50 req/s). Más 2 pedidos de 10 platos por minuto |
| **Perfil AWS** | 50 VUs, 10 min de meseta, 1 pedido/min |
| **Umbrales** | S1, S2, S10, S3, S4, S5; `orders_incomplete_at_end = 0` |
| **Qué detecta** | Degradación del p95 por contención de lectura; throttles inesperados (no debería haber 429 a carga normal); saga que no drena |
| **Trigger** | Antes de cada release que toque APIs |

El nº de dashboards simultáneos no está en la spec: 100 VUs es el valor base del skill; ajústalo con `DASH_VUS`.

### 8.2 Stress — punto de quiebre del ingreso

| | |
|---|---|
| **Script** | `load/scenarios/stress.js` |
| **Objetivo** | Encontrar dónde se rompe el ingreso y comprobar que la degradación es *graceful* |
| **Pregunta** | "¿A qué tasa empieza `orders` a rechazar (429) o degradarse, y lo hace de forma ordenada, sin 5xx ni datos corruptos, y se recupera?" |
| **Hipótesis** | El punto de quiebre es `reservedConcurrency: 20` de `orders` (~250 req/s a ~80 ms/petición), **no** DynamoDB |
| **Perfil local** | Tasa de llegada 100 -> 200 -> 300 -> 400 req/s (5/5/10/10 min), enfriamiento 1 min |
| **Perfil AWS** | 20 -> 50 -> 100 -> 150 req/s, 2 min por escalón |
| **Mezcla** | 70 % `GET /dashboard`; 30 % `POST /orders` con `quantity: 0` (400, **no persiste ni publica**: mide el borde sin cargar la saga); canario: 1 pedido válido de 1 plato cada 10 s |
| **Umbrales** | `status_5xx < 1 %` con `abortOnFail`; canario p95 < 1000 ms; inventario no negativo; 0 platos perdidos |
| **Lectura** | Un fallo de latencia aquí es el **hallazgo** ("el SLA se rompe a X req/s"), no una regresión. `throttled_429` se reporta |
| **Trigger** | Antes de un evento de alto tráfico |

Se usa tasa de llegada (modelo abierto), no VUs fijos: con VUs, un servidor lento reduce la carga ofrecida y esconde el quiebre. Las "300 req/s" del perfil local no se alcanzan si la máquina local satura antes; `dropped_iterations` de k6 lo delata.

### 8.3 Spike — pico repentino y recuperación

| | |
|---|---|
| **Script** | `load/scenarios/spike.js` |
| **Objetivo** | Cold start, recuperación y concurrencia sobre una misma clave de idempotencia |
| **Preguntas** | (1) ¿Qué pasa con el cold start al pasar de 5 a N req/s en 30 s? (2) ¿Vuelve el SLA cuando el pico termina (fase `recovery`)? (3) ¿Cinco "dobles clics" simultáneos producen una sola orden? (H1) |
| **Perfil** | 0-60 s base (5 req/s) · 30 s de subida a `SPIKE_RPS` · 60 s de pico · 30 s de bajada · 300 s de recuperación. Local `SPIKE_RPS=800` (equivalente al "800 VUs" del skill), AWS 60 |
| **Paralelo** | `double_click`: cada 0,5 s, 5 POST simultáneos con la misma clave durante 60 s (120 claves) |
| **Umbrales** | p95 del dashboard < 800 ms en `base` y `recovery`; < 2000 ms en `peak`; `idempotency_violations = 0`; S1 con 5 peticiones simultáneas por clave |
| **Trigger** | Antes de la demo / evento programado |

### 8.4 Soak — resistencia

| | |
|---|---|
| **Script** | `load/scenarios/soak.js` |
| **Objetivo** | Detectar degradación con el tiempo. Mínimo **120 min** (CoE); el script lo exige (`ALLOW_SHORT_SOAK=yes` solo para ensayar) |
| **Pregunta** | Son Lambdas efímeras: no hay un proceso con *memory leak* que cazar. Lo que puede degradarse: deriva de latencia, crecimiento de tablas e índices (`idempotency`, `purchases`, GSIs `byStatus`), estado de módulo del contenedor de `market` (circuit breaker), y fugas lentas hacia la DLQ. ¿Se mantiene el SLA a las 2 h igual que al minuto 5? |
| **Perfil local** | 100 VUs lectores constantes + 1 pedido de 10 platos por minuto, 2 h |
| **Perfil AWS** | 5 VUs + 1 pedido de 5 platos cada 3 min, 2 h (~40 pedidos). Régimen estacionario: el stock cicla y la bodega vive comprando al stub |
| **Umbrales** | S1; S10 con thresholds separados para el primer 15 % (`early`) y el último 15 % (`late`); S13 (`run.sh` imprime el ratio con `jq`); invariantes S3-S5; DLQ = 0 al final |
| **Limitación** | La tabla `idempotency` expira a las 24 h (TTL): un soak de 2 h no ejercita la expiración. Eso requiere una prueba de 24 h+ que no cabe en el presupuesto. El drenaje final solo ve los últimos 50 pedidos (`GET /orders?limit=50`) |
| **Trigger** | Release mayor |

### 8.5 Smoke (línea base del pipeline)

`load/scenarios/smoke.js`: 1 VU, 1 iteración, ~25 invocaciones. Verifica CRITERIO-1.1, 1.2 (0, -3, 1.5, 501 y sin clave), 1.3 y 3.1/3.2. Es la **línea base de performance obligatoria en CI** (CoE) y la puerta de entrada: si falla, no se lanza nada más. Complementa el smoke test post-despliegue de `DEPLOYMENT.md §4`.

---

## 9. Cómo ejecutar

### 9.1 Estructura

```
load/
├── run.sh                          lanzador: preflight de la plaza, colas limpias, observador, k6, veredicto
├── lib/common.js                   config por entorno, helpers HTTP, guardias (stub, reset)
├── lib/drain.js                    espera de drenaje + invariantes (inventario, platos perdidos)
├── market-stub/server.mjs          doble de la plaza (servidor local y handler de Lambda)
├── scripts/observe.sh              profundidad de colas y DLQ -> CSV
└── scenarios/
    ├── smoke.js  load.js  stress.js  spike.js  soak.js
    ├── burst-500.js                el escenario crítico
    └── market-contract-check.js    único que toca la plaza real (manual, <= 10 llamadas)
```

Resultados en `load/results/` (CSV de colas y `summary.json`; se crea al ejecutar). Requisitos: k6 >= 0.50, `aws` CLI (para colas y CloudWatch; sin él, `run.sh` omite esas comprobaciones), `jq` (opcional, deriva del soak), Docker (local).

### 9.2 Local

```bash
docker compose up -d                                        # LocalStack + Redpanda + 5 servicios
# stub de la plaza y re-apuntado de market: ver §3.3

bash load/run.sh smoke                                      # 1. siempre primero
STUB_URL=http://localhost:4010 bash load/run.sh burst-500   # 2. el que importa (SHAPE=single)
SHAPE=many STUB_URL=http://localhost:4010 bash load/run.sh burst-500
bash load/run.sh load
bash load/run.sh spike
bash load/run.sh stress                                     # ~35 min, perfil del skill
bash load/run.sh soak                                       # 2 h, 100 VUs
```

Sin `run.sh` (sin preflight, bajo tu responsabilidad):

```bash
k6 run -e BASE_URL=http://localhost:3001 -e MARKET_MODE=stub -e STUB_URL=http://localhost:4010 \
       load/scenarios/burst-500.js
```

### 9.3 Despliegue (AWS)

```bash
export TARGET=aws
export BASE_URL=<OrdersApiUrl del CDK>          # sin barra final
export ALLOW_RESET=yes                          # los escenarios llaman a POST /admin/reset
export AWS_PROFILE=<perfil SSO>                 # credenciales fuera del repo

# Preparación (§3.4): stub desplegado + cdk deploy con marketApiBaseUrl y eventSourcesEnabled=true
bash load/run.sh smoke
bash load/run.sh burst-500
bash load/run.sh spike
bash load/run.sh load
bash load/run.sh soak                           # mini-soak AWS (5 VUs, 2 h)
bash load/run.sh stress                         # una sola vez

# Al terminar: cdk deploy --context eventSourcesEnabled=false ; borrar la Lambda del stub
```

`POST /admin/reset` **borra los datos de la demo**. No ejecutes contra el despliegue que vaya a evaluar un tercero sin avisar y sin resetear después. Si un escenario falla a medias, el siguiente `run.sh` abortará por colas sucias (paso 2); purga o espera.

### 9.4 Parámetros

| Variable | Escenario | Defecto local / AWS |
|---|---|---|
| `SHAPE` | burst | `single` (1 x 500) o `many` (`ORDERS_MANY` x `QTY_EACH`, 50 x 10) |
| `INGRESS_CONCURRENCY` | burst | 15 |
| `DRAIN_TIMEOUT_S` / `DRAIN_BUDGET_S` / `STALL_S` / `POLL_S` | burst | 900 / 600 / 240 / 2 local, 5 AWS |
| `DASH_VUS`, `HOLD`, `ORDER_RATE_PER_MIN`, `ORDER_QTY` | load | 100/15m/2/10 local · 50/10m/1/10 AWS |
| `STAGES_RPS`, `STAGE_MIN` | stress | `100,200,300,400` + `5,5,10,10` local · `20,50,100,150` + `2,2,2,2` AWS |
| `SPIKE_RPS`, `BASE_RPS` | spike | 800 / 5 local · 60 / 5 AWS |
| `DASH_VUS`, `ORDER_EVERY_S`, `ORDER_QTY`, `DURATION` | soak | 100/60/10/2h local · 5/180/5/2h AWS |
| `SETTLE_TIMEOUT_S` | run.sh | 720 |

Códigos de salida de k6: 0 = thresholds OK; 99 = algún threshold falló. `run.sh` agrega: 1 = fallo (k6 o DLQ), 2 = preflight de la plaza, 4 = colas sucias.

### 9.5 Secuencia recomendada y criterio de salida

1. `smoke` local -> verde.
2. `burst-500` local, `single` y `many` -> verde (invariantes y single-flight).
3. `load`, `spike` local -> verde.
4. `burst-500` **en AWS** -> este es el veredicto de §7.2. Si falla, corregir antes de seguir.
5. `stress`, `soak` local; mini-soak AWS.

La estrategia se da por cumplida cuando: S1-S9 verdes en `burst-500` AWS, DLQ = 0 y `TransactionConflict` explicado (ausente o absorbido); `spike` sin `idempotency_violations`; y coste real medido <= estimado (§6).

---

## 10. Limitaciones y supuestos

- **No ejecuté nada.** Los scripts son revisión estática. Puede haber errores de sintaxis o de versión de k6.
- Los volúmenes de mensajes de §6 son un **modelo**; hay que contrastarlos con `NumberOfMessages*` y `ConsumedCapacity` tras la primera ejecución y corregir la tabla.
- Se asume que `GET /orders?limit=50` devuelve los pedidos más recientes; con `SHAPE=many` y más de 50 pedidos previos se perdería visibilidad (por eso `ORDERS_MANY <= 50` y el reset previo).
- `GET /inventory` solo expone `quantity`; no se puede comprobar en k6 la conservación `5 + totalPurchased - totalConsumed`. Se puede hacer fuera de banda leyendo las filas de `free-lunch-inventory` (`totalConsumed`, `totalPurchased`): es la verificación recomendada para detectar la fuga de §7.2-c.
- La distribución de ventas de la plaza real es un supuesto hasta ejecutar `market-contract-check`.
- No se prueba `ai-insights` bajo carga (§2.3).
