# ADR-0005 — Saga coreografiada con compensación

**Estado:** Aceptada · **Fecha:** 2026-10-09

## Contexto

Preparar un plato cruza cuatro servicios (orders → kitchen → warehouse → market) y toca cuatro
tablas distintas. No hay transacción distribuida posible, y el reto exige **automatización
total** y que **ningún pedido se pierda**.

## Alternativas evaluadas

| Opción | Acoplamiento | Punto único de falla | Veredicto |
|---|---|---|---|
| **A. Saga coreografiada (eventos)** | Bajo | No | **Elegida** |
| B. Saga orquestada (Step Functions) | Medio | El orquestador | Buena trazabilidad, pero servicio "dios" y free tier limitado |
| C. Llamadas HTTP síncronas encadenadas | Alto | Cada salto | Fallos en cascada; no absorbe ráfagas |

## Decisión

**Coreografía:** cada servicio reacciona a eventos y publica el suyo. Nadie dirige.

```
OrderPlaced          → kitchen   crea N platos con receta aleatoria
DishCreated          → warehouse intenta reserva atómica (TransactWriteItems)
  ├─ éxito  IngredientsReserved  → kitchen   PREPARING → DELIVERED
  └─ falla  IngredientsShortage  → market    compra SOLO lo faltante
                IngredientsPurchased → warehouse ADD quantity → reintento del plato
DishDelivered        → orders    contador atómico; al completarse → Order COMPLETED
```

### Reserva y consumo son la misma escritura

El enunciado dice *"al prepararlo, se descuentan del inventario"*. En lugar de un two-phase
commit (reservar → confirmar), **el descuento ocurre en el momento de la reserva**, en una sola
operación atómica. Si el plato fracasa de forma definitiva, se ejecuta la **compensación**:
`ADD quantity` devuelve los ingredientes al inventario. Menos estados, menos cosas que romperse.

### Cómo se garantiza que no se pierda nada

| Garantía | Mecanismo |
|---|---|
| **At-least-once** | SQS no borra el mensaje hasta que el handler confirma |
| **Efecto exactly-once** | Cada consumer es idempotente: `idempotency` con `attribute_not_exists(pk)` **antes** del efecto |
| **Nada se pierde en silencio** | DLQ con `maxReceiveCount: 3` + alarma CloudWatch sobre profundidad de DLQ |
| **Reintento sin bloquear** | Reencolado con backoff exponencial + jitter |
| **Trazabilidad** | `correlationId` (orden) y `causationId` (evento padre) en todo evento y log |

### Espera por ingredientes: reintento con backoff

Cuando falta stock, el plato queda en `AWAITING_INGREDIENTS` y su mensaje se reencola con
backoff exponencial + jitter. Cuando el market repone, el siguiente reintento encuentra stock
y la transacción pasa.

Se eligió esto frente a un índice de "platos en espera por ingrediente" despertado por
`StockReplenished` porque es **mucho más simple y es correcto por construcción**: no hay una
lista que pueda desincronizarse. El costo es alguna invocación de más, irrelevante dentro del
free tier. El índice de espera queda documentado como optimización futura si el volumen lo pidiera.

> **`quantitySold: 0` nunca hace fallar un plato.** Es una respuesta de negocio ("hoy no hay"),
> no un error. El plato espera; la jornada no se detiene.

## Consecuencias

**Positivas** — sin punto único de falla; servicios desplegables y escalables por separado;
añadir un consumidor nuevo (p. ej. analítica) no toca a nadie; absorbe ráfagas por diseño.

**Negativas** — el flujo completo no está en un solo archivo, cuesta más leerlo (mitigado:
diagrama en `ARCHITECTURE.md` + `correlationId` extremo a extremo); consistencia eventual —
el dashboard puede ir 1-2 s atrás (aceptable y comunicado en la UI con "última actualización");
depurar exige disciplina de observabilidad.

---

## Revisión — 2026-10-13: AWS cortó el bucle de espera

El mecanismo de espera por ingredientes republica `DishCreated` a la misma cola que el
servicio consume. Para AWS eso es un **bucle recursivo**: Lambda → SNS → SQS → la misma
Lambda. Su detección lo cortó a las 16 iteraciones y llegó un aviso por correo:

```
AWS_LAMBDA_RUNAWAY_TERMINATION_NOTIFICATION
RecursiveInvocationsDropped = 16
```

Explicó algo que habíamos diagnosticado a medias: un plato se quedó esperando en el
intento 17 y el `market` dejó de recibir invocaciones. Creímos que era solo un error de
deduplicación —lo era en parte— pero **AWS había matado el bucle**.

**Decisión:** `recursiveLoop: ALLOW` en `warehouse` y `market`, los dos únicos que se
republican. Es el camino documentado por AWS para patrones recursivos intencionados.

**Pero permitirlo sin más sería quitar una red sin poner otra.** El servicio usaba
`MAX_RESERVE_ATTEMPTS = 0` (ilimitado) para cumplir RN-08 al pie de la letra. Un bucle
sin tope más la recursión permitida deja el sistema sin ningún freno: ni el de AWS ni el
propio. Ahora el tope es **150 intentos**, que con el backoff de 4 s son unos 10 minutos
de espera antes de rendirse; al fallar, la saga compensa devolviendo los ingredientes.

> **Lo que esto enseña:** RN-08 dice que `quantitySold: 0` no debe fallar un plato, y lo
> interpretamos como "reintentar para siempre". La plataforma nos obligó a poner un
> número. Diez minutos de espera honran la regla; el infinito no era una decisión, era
> la ausencia de una.

**Se revisaría si:** el flujo creciera a muchos más pasos con reglas condicionales complejas,
donde Step Functions daría mejor trazabilidad visual.
