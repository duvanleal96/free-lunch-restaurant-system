# ARCHITECTURE.md

Documento técnico de referencia. Las decisiones y sus porqués están en [`adr/`](adr/);
aquí está el **qué** y el **cómo**: límites de servicios, contratos de eventos y flujos.

---

## 1. Contexto

```
┌──────────┐   HTTPS   ┌─────────────────────┐
│ Gerente  │──────────▶│ Dashboard (Vercel)  │
└──────────┘           └──────────┬──────────┘
                                  │ Lambda Function URL
                       ┌──────────▼──────────┐      ┌──────────────────────┐
                       │  Free Lunch System  │─────▶│ Plaza de mercado     │
                       │      (AWS)          │      │ recruitment.alegra   │
                       └──────────┬──────────┘      └──────────────────────┘
                                  │
                                  ▼
                           ┌──────────────┐
                           │ Google Gemini│
                           └──────────────┘
```

## 2. Límites de servicio

| Servicio | Posee | Publica | Consume | Expuesto |
|---|---|---|---|---|
| **orders** | `Order`, estado de la jornada | `OrderPlaced` | `DishDelivered`, `DishFailed` | **Sí** (API pública) |
| **kitchen** | `Dish`, catálogo de recetas | `DishCreated`, `DishDelivered`, `DishFailed` | `OrderPlaced`, `IngredientsReserved` | No |
| **warehouse** | `Inventory` | `IngredientsReserved`, `IngredientsShortage` | `DishCreated`, `IngredientsPurchased`, `DishFailed` | No |
| **market** | `Purchase` | `IngredientsPurchased`, `PurchaseFailed` | `IngredientsShortage` | No |
| **ai-insights** | — (solo lectura) | — | — | **Sí** (API de IA) |

> `orders` y `ai-insights` son los únicos con Function URL pública. Los demás solo se
> alcanzan por eventos. Esto reduce la superficie de ataque a dos puntos.

## 3. Contratos de eventos

Definidos con Zod en `packages/contracts`, validados **al publicar y al consumir**.

### Sobre común

```ts
interface EventEnvelope<T> {
  eventId: string;        // UUID v7 — clave de idempotencia
  eventType: string;      // 'OrderPlaced'
  version: 1;             // versionado explícito del contrato
  occurredAt: string;     // ISO-8601 UTC
  correlationId: string;  // orderId — atraviesa toda la saga
  causationId: string;    // eventId del evento que lo provocó
  payload: T;
}
```

`correlationId` + `causationId` permiten reconstruir el árbol causal completo de un pedido
desde los logs. Es la herramienta principal de depuración de la coreografía (ADR-0005).

### Catálogo

| Evento | Payload | `MessageGroupId` |
|---|---|---|
| `OrderPlaced` | `{ orderId, quantity, requestedAt }` | `orderId` |
| `DishCreated` | `{ dishId, orderId, recipeId, ingredients: [{ingredient, quantity}] }` | `dishId` |
| `IngredientsReserved` | `{ dishId, orderId, reservedAt }` | `dishId` |
| `IngredientsShortage` | `{ dishId, orderId, missing: [{ingredient, quantity}], attempt }` | `ingredient` |
| `IngredientsPurchased` | `{ ingredient, quantity, purchaseId, dishId }` | `ingredient` |
| `PurchaseFailed` | `{ ingredient, purchaseId, reason: 'NOT_AVAILABLE' \| 'UPSTREAM_ERROR', attempt }` | `ingredient` |
| `DishDelivered` | `{ dishId, orderId, recipeId, deliveredAt }` | `orderId` |
| `DishFailed` | `{ dishId, orderId, reason }` | `orderId` |

**Regla de versionado:** los campos solo se añaden, nunca se quitan ni cambian de tipo.
Un cambio incompatible crea `version: 2` y ambos conviven hasta que todos los consumidores migren.

## 4. Máquina de estados del plato

```
          ┌─────────┐
          │ PENDING │
          └────┬────┘
               │ receta aleatoria asignada
      ┌────────▼─────────┐
      │ RECIPE_ASSIGNED  │
      └────────┬─────────┘
               │ DishCreated
   ┌───────────▼────────────┐   falta stock    ┌────────────┐
   │ AWAITING_INGREDIENTS   │─────────────────▶│ PURCHASING │
   └───────────┬────────────┘◀─────────────────└────────────┘
               │ reserva atómica OK   stock repuesto
         ┌─────▼─────┐
         │ PREPARING │
         └─────┬─────┘
         ┌─────▼─────┐          ┌────────┐
         │ DELIVERED │          │ FAILED │ ← solo tras agotar la política de reintentos
         └───────────┘          └────────┘
```

`FAILED` dispara la **compensación** de la saga: `ADD quantity` devuelve al inventario lo que
ya se hubiera descontado.

## 5. Flujo detallado: 50 platos, stock de 5 tomates

```
1. POST /orders {quantity:50, Idempotency-Key: <uuid>}
   orders → Order(PENDING) → OrderPlaced → 202 Accepted (~50 ms, el gerente no espera)

2. kitchen ← OrderPlaced
   50 × Dish con receta aleatoria → 50 × DishCreated (MessageGroupId=dishId → alto paralelismo)

3. warehouse ← DishCreated × 50   (concurrencia real)
   TransactWriteItems por plato, todo-o-nada:
     ✔ los que caben en el stock   → IngredientsReserved
     ✘ ConditionalCheckFailed      → IngredientsShortage{missing}
   ► El inventario NO puede quedar negativo: lo impide ConditionExpression, no el orden.

4. market ← IngredientsShortage × N  (MessageGroupId = 'tomato')
   ► SQS FIFO entrega UN mensaje en vuelo por grupo → una sola compra concurrente de tomate.
   ► Antes de llamar a la plaza, relee el stock: si otra compra ya cubrió el faltante, descarta.
   GET /farmers-market/buy?ingredient=tomato
     quantitySold > 0 → Purchase(OK) → IngredientsPurchased
     quantitySold = 0 → Purchase(NOT_AVAILABLE) → reencola con backoff + jitter

5. warehouse ← IngredientsPurchased
   ADD quantity (atómico) → los platos en espera reintentan y pasan

6. kitchen ← IngredientsReserved → PREPARING → DELIVERED → DishDelivered
7. orders  ← DishDelivered → ADD deliveredCount :1 → al llegar a 50 → Order(COMPLETED)
```

## 6. API pública

| Método | Ruta | Descripción |
|---|---|---|
| `POST` | `/api/v1/orders` | Crea un pedido. Body `{ quantity: 1..500 }`. Header `Idempotency-Key`. → `202` |
| `GET` | `/api/v1/orders` | Historial de pedidos (paginado) |
| `GET` | `/api/v1/orders/{id}` | Detalle de un pedido con sus platos |
| `GET` | `/api/v1/dashboard` | **Agregado**: los 5 bloques en una respuesta. Soporta `ETag` |
| `GET` | `/api/v1/inventory` | Inventario actual |
| `GET` | `/api/v1/purchases` | Historial de compras en la plaza |
| `GET` | `/api/v1/recipes` | Las 6 recetas con sus ingredientes |
| `POST` | `/api/v1/ai/briefing` | Resumen ejecutivo de la jornada |
| `POST` | `/api/v1/ai/chat` | Copiloto del gerente |
| `POST` | `/api/v1/admin/reset` | Reinicia inventario y datos de la demo |

**Errores**, formato uniforme:
```json
{ "error": { "code": "INVALID_QUANTITY", "message": "...", "traceId": "..." } }
```

## 7. Observabilidad

- **Logs** JSON estructurados con `correlationId`, `causationId`, `dishId`, `service`.
  Retención 7 días (control de costo).
- **Métricas.** ⚠️ **Pendiente de implementar.** El diseño contempla CloudWatch EMF para
  platos por estado, p95 de entrega, tasa de acierto de compras y `ConditionalCheckFailed`
  por ingrediente, pero **el código todavía no las emite**. Hoy esos valores solo se obtienen
  con consultas de Logs Insights sobre los logs estructurados (ver
  `docs/output/qa/performance-strategy.md`). La profundidad de colas y DLQ sí está disponible:
  son métricas nativas de SQS.
- **Alarmas:** profundidad de DLQ > 0 · errores de Lambda > 1 % · presupuesto > USD 1.
- **Trazas:** AWS X-Ray en modo muestreo.

## 8. Seguridad

- IAM de **mínimo privilegio por función**: la Lambda de `kitchen` no tiene permiso sobre la
  tabla `inventory`. El aislamiento entre servicios se hace cumplir, no se confía.
- Sin credenciales de larga vida: GitHub Actions se autentica con **OIDC**.
- La API key de Gemini vive en **SSM Parameter Store** (SecureString), nunca en el repo.
- Validación de toda entrada con Zod en el borde; `quantity` acotado a 1..500.
- Rate limiting por IP en las Function URLs; CORS restringido al dominio del dashboard.
- Sin PII: el sistema no almacena datos de comensales.
