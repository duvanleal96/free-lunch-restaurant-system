# API.md

Referencia de la API pública. Base local: `http://localhost:4000`.
En AWS, la Function URL del servicio `orders` (y otra para `ai-insights`).

Todas las rutas van bajo `/api/v1`.

---

## Formato de error

Uniforme en toda la API:

```json
{ "error": { "code": "INVALID_QUANTITY", "message": "…", "traceId": "…" } }
```

| Código | HTTP | Cuándo |
|---|---|---|
| `INVALID_QUANTITY` | 400 | Cantidad no entera, < 1 o > 500 |
| `MISSING_IDEMPOTENCY_KEY` | 400 | Falta el header `Idempotency-Key` |
| `INVALID_BODY` | 400 | Cuerpo que no valida contra el esquema |
| `ORDER_NOT_FOUND` | 404 | El pedido no existe |
| `NOT_FOUND` | 404 | Ruta inexistente |
| `ORDER_IN_PROGRESS` | 409 | Otra petición simultánea tiene esa clave. Reintentar |
| `AI_UNAVAILABLE` | 503 | Gemini caído o sin configurar. El tablero sigue funcionando |
| `INTERNAL_ERROR` | 500 | Fallo inesperado |

---

## Pedidos

### `POST /api/v1/orders`

Crea un pedido de *N* platos. **Asíncrono**: responde antes de preparar nada.

| | |
|---|---|
| Header | `Idempotency-Key: <uuid>` — **obligatorio** |
| Body | `{ "quantity": 1..500 }` |
| `202` | Pedido creado |
| `200` | La clave ya existía: devuelve el mismo pedido (CRITERIO-1.3) |
| `400` | `INVALID_QUANTITY` · `MISSING_IDEMPOTENCY_KEY` |
| `409` | `ORDER_IN_PROGRESS` |

```json
{
  "orderId": "01a12d75-3c96-755e-bacc-2ec6abeb3e31",
  "quantity": 10, "status": "PENDING",
  "deliveredCount": 0, "failedCount": 0,
  "createdAt": "2026-10-12T00:13:40.374Z",
  "updatedAt": "2026-10-12T00:13:40.374Z"
}
```

> **Por qué la clave es obligatoria.** El gerente pulsa un botón bajo presión; el doble
> clic es la norma, no la excepción. Sin la clave no hay forma de distinguir "quiero 10
> platos más" de "se me fue el dedo".

### `GET /api/v1/orders`
`?limit` (máx 50) · `?cursor` → `{ "items": [...], "nextCursor": "…" | null }`

### `GET /api/v1/orders/{orderId}`
El pedido con sus platos. `404 ORDER_NOT_FOUND` si no existe.

---

## Tablero

### `GET /api/v1/dashboard`

Los cinco bloques que exige HU-03 en **una sola respuesta**, para que el tablero no tenga
que coordinar cinco peticiones cada 2 segundos.

Soporta `ETag` / `If-None-Match` → `304`.

```json
{
  "inventory":        [{ "ingredient": "tomato", "quantity": 3, "updatedAt": "…" }],
  "dishesInProgress": [{ "dishId": "…", "orderId": "…", "recipeId": "…", "status": "…" }],
  "recentOrders":     [{ "orderId": "…", "quantity": 10, "status": "COMPLETED", "deliveredCount": 10 }],
  "recentPurchases":  [{ "ingredient": "lettuce", "quantityRequested": 1, "quantitySold": 3, "status": "SUCCESS" }],
  "recipes":          [{ "recipeId": "…", "name": "…", "ingredients": [] }],
  "stats": { "totalDelivered": 10, "totalInProgress": 0, "totalFailed": 0, "p95DeliveryMs": 4336 },
  "generatedAt": "2026-10-12T00:14:20.000Z"
}
```

### `GET /api/v1/inventory` · `GET /api/v1/purchases` · `GET /api/v1/recipes`

Cada bloque por separado. `purchases` registra **todo** intento de compra, exitoso o no
(RN-09): `SUCCESS`, `NOT_AVAILABLE` (la plaza devolvió 0) o `UPSTREAM_ERROR`.

### `POST /api/v1/admin/reset`

Restaura el inventario a 5 por ingrediente y limpia los pedidos.

> Por mínimo privilegio, `orders` no puede borrar las tablas de otros servicios, así que
> `dishes` y `purchases` **no se purgan**. Para un estado totalmente limpio:
> `docker compose down -v` en local, o redesplegar en AWS.

---

## Asistente de IA

Servicio `ai-insights`, con su propia Function URL. Si Gemini no está disponible responde
`503 AI_UNAVAILABLE` **sin afectar al resto del tablero** (CRITERIO-4.4).

### `POST /api/v1/ai/briefing`

Resumen ejecutivo en español. Cacheado 60 s.

```json
{
  "summary": "Van 128 platos entregados de 200…",
  "bottleneck": { "ingredient": "tomato", "criticality": 0.12, "stock": 0, "expectedDemand": 12.33 },
  "recommendations": ["…"],
  "generatedAt": "…", "cached": false
}
```

> **`bottleneck` lo calcula el sistema, no el modelo** (RN-14):
> `criticality = stock / (platos_pendientes × consumo_esperado)`.
> Gemini solo redacta `summary` y `recommendations`. Ver [ADR-0007](adr/0007-estrategia-de-ia.md).

### `POST /api/v1/ai/chat`

`{ "message": "¿por qué va tan lento?", "history": [...] }` →
`{ "reply": "…", "toolsUsed": ["getInventory"] }`

Function calling sobre **cinco herramientas de solo lectura**: `getInventory`,
`getOrdersSummary`, `getPurchaseHistory`, `getRecipes`, `getDishStatus`. No hay consulta
libre ni herramienta de escritura: el peor resultado de una inyección de prompt es leer
datos que ya son públicos en el tablero.

### `GET /api/v1/ai/health`

Liveness y modelo configurado. Útil para distinguir "la IA está caída" de "la IA no está
configurada".
